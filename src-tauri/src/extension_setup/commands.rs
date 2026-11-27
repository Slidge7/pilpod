//! Tauri command surface — translation only.
//!
//! Each command: unlock managed state → call a `service.rs` function → map the
//! typed error to a string. No decisions are made here, which is why there are
//! no tests in this file; the logic they would cover lives in `service.rs` and
//! is tested there against `MockOps`.
//!
//! Windows-only: every command needs a real browser to launch, and browser
//! detection is Win32. The module is registered from `app/handlers.rs`.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, State};

use crate::browser_bridge::connections::{kill_ws_connection, WsConnectionMap};
use crate::browser_detector::{
    emit_browsers_to_ui, DetectedBrowsersState, ExtensionInstalledState, ReconnectingBrowsersState,
};
use crate::browser_tabs::{BrowserCommandsQueue, BrowserSlotsMap};

use super::install_probe::{self, CompanionInstall};
use super::launcher::{BrowserOps, SystemOps};
use super::quick_install::{
    self, BrowserCaps, BrowserPlan, BrowserResult, InstallPick, InstallTarget, RegistryOps,
    SystemRegistry,
};
use crate::browser_profiles::{BrowserProfileInfo, ProfileCompanion};
use super::service::{self, BrowserFacts, ConnectOutcome, SetupGateState, SetupOverview};
use super::{now_ms, ActivationStoreHandle};

/// Lock the store, run `f`, and turn a poisoned mutex into a plain error rather
/// than a panic that would take down the command thread.
fn with_store<T>(
    state: &ActivationStoreHandle,
    f: impl FnOnce(&mut super::ActivationStore) -> T,
) -> Result<T, String> {
    let mut guard = state
        .lock()
        .map_err(|_| "activation store unavailable".to_string())?;
    Ok(f(&mut guard))
}

/// How long an on-disk companion probe stays good for.
///
/// The probe parses every Chromium profile's preferences JSON (see
/// `install_probe`). That is real disk I/O, and it cannot meaningfully change
/// between two calls milliseconds apart. Kept short because the open guide
/// polls the overview to notice an install landing.
const DISK_SCAN_TTL: Duration = Duration::from_secs(3);

type DiskScanCache = HashMap<String, (Instant, Option<CompanionInstall>)>;

static DISK_SCAN: LazyLock<Mutex<DiskScanCache>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// `install_probe::probe_browser` behind a short TTL. A poisoned lock falls
/// through to a live scan rather than panicking — worst case is the old cost.
fn companion_cached(browser_id: &str) -> Option<CompanionInstall> {
    let now = Instant::now();

    if let Ok(cache) = DISK_SCAN.lock() {
        if let Some((at, hit)) = cache.get(browser_id) {
            if now.saturating_duration_since(*at) < DISK_SCAN_TTL {
                return hit.clone();
            }
        }
    }

    let fresh = install_probe::probe_browser(browser_id);
    if let Ok(mut cache) = DISK_SCAN.lock() {
        cache.insert(browser_id.to_string(), (now, fresh.clone()));
    }
    fresh
}

/// Drop every cached on-disk probe. Called when the user acts on the guide, so
/// "I just installed it" is never answered from a stale scan.
pub fn invalidate_disk_scan_cache() {
    if let Ok(mut cache) = DISK_SCAN.lock() {
        cache.clear();
    }
}

/// Assemble the per-browser facts the overview needs.
///
/// Takes the detector's cached list — which its own 2-second loop keeps fresh —
/// instead of calling `build_detected_browsers()`. That function opens a
/// `CreateToolhelp32Snapshot` over every process on the machine and resolves an
/// image path per PID; running it again here duplicated work the detector had
/// already done, on a command the UI could call many times a second.
fn collect_facts(
    detected: &DetectedBrowsersState,
    dropped: &HashSet<String>,
) -> Vec<BrowserFacts> {
    let cached = detected
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    cached
        .into_iter()
        .map(|d| {
            // Never read disk profile/preferences files for a dropped browser.
            let companion = if dropped.contains(&d.id) {
                None
            } else {
                companion_cached(&d.id)
            };
            BrowserFacts {
                icon_url: crate::browser_icon::data_url_for_browser(&d.id),
                companion,
                id: d.id,
                display_name: d.display_name,
                running: d.running,
            }
        })
        .collect()
}

/// Everything the setup screen renders, in one round trip.
///
/// **Call this only while the setup UI is actually on screen.** It is the
/// expensive end of this module: a full join over the browser catalog plus a
/// base64 PNG per browser. For the first-run gate and the menu badge — which
/// are live for the whole session — use [`extension_setup_gate_state`].
#[tauri::command]
pub fn extension_setup_overview(
    state: State<'_, ActivationStoreHandle>,
    detected: State<'_, DetectedBrowsersState>,
) -> Result<SetupOverview, String> {
    let dropped: HashSet<String> = with_store(&state, |store| {
        store
            .data()
            .browsers
            .iter()
            .filter(|(_, rec)| rec.state.is_dropped())
            .map(|(id, _)| id.clone())
            .collect()
    })?;
    let facts = collect_facts(&detected, &dropped);
    with_store(&state, |store| {
        service::build_overview(&facts, store, &SystemOps)
    })
}

/// The cheap counterpart to [`extension_setup_overview`]: just enough to decide
/// whether the onboarding gate appears and what number the menu badge shows.
///
/// Reads the activation store and the detector's cached id list. No process
/// enumeration, no profile scan, no icons.
#[tauri::command]
pub fn extension_setup_gate_state(
    state: State<'_, ActivationStoreHandle>,
    detected: State<'_, DetectedBrowsersState>,
) -> Result<SetupGateState, String> {
    let ids: Vec<String> = detected
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .map(|d| d.id.clone())
        .collect();

    with_store(&state, |store| service::build_gate_state(&ids, store))
}

/// Launch the given browser at the Chrome Web Store listing. Returns the URL.
#[tauri::command]
pub fn extension_setup_open_listing(
    state: State<'_, ActivationStoreHandle>,
    browser_id: String,
) -> Result<String, String> {
    // The user is about to install; the next probe must not answer from a scan
    // taken before they did.
    invalidate_disk_scan_cache();
    let ops: &dyn BrowserOps = &SystemOps;
    with_store(&state, |store| {
        service::open_store_listing(ops, store, &browser_id, now_ms())
    })?
    .map_err(String::from)
}

/// The row's main button: open whatever gets this browser connected — the
/// store if the companion is missing, the extensions page if it is switched
/// off, or the companion's options page if it is installed but not connected.
/// Always probes live: this is the moment a stale answer would send the user
/// to the wrong page.
#[tauri::command]
pub fn extension_setup_connect(
    state: State<'_, ActivationStoreHandle>,
    browser_id: String,
) -> Result<ConnectOutcome, String> {
    invalidate_disk_scan_cache();
    let companion = companion_cached(&browser_id);
    let ops: &dyn BrowserOps = &SystemOps;
    with_store(&state, |store| {
        service::connect_browser(ops, store, &browser_id, companion.as_ref(), now_ms())
    })?
    .map_err(String::from)
}

/// Open the browser's own extensions page, deep-linked to our item.
#[tauri::command]
pub fn extension_setup_open_extensions_page(browser_id: String) -> Result<String, String> {
    invalidate_disk_scan_cache();
    service::open_extensions_page(&SystemOps, &browser_id).map_err(String::from)
}

/// "Skip for now" for one browser.
#[tauri::command]
pub fn extension_setup_skip(
    state: State<'_, ActivationStoreHandle>,
    browser_id: String,
) -> Result<bool, String> {
    with_store(&state, |store| {
        service::skip_browser(store, &browser_id, now_ms())
    })
}

/// Drop any browser from PilPod: stop reading from it immediately, close live
/// bridge sessions, evict cached slots/profiles, and remove it from every view
/// except Browser Setup.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn extension_setup_drop(
    app: AppHandle,
    state: State<'_, ActivationStoreHandle>,
    detected: State<'_, DetectedBrowsersState>,
    slots: State<'_, BrowserSlotsMap>,
    commands: State<'_, BrowserCommandsQueue>,
    ext_store: State<'_, ExtensionInstalledState>,
    reconnecting: State<'_, ReconnectingBrowsersState>,
    ws_connections: State<'_, WsConnectionMap>,
    browser_id: String,
) -> Result<bool, String> {
    let changed = with_store(&state, |store| {
        service::drop_browser(store, &browser_id, now_ms())
    })?;
    invalidate_disk_scan_cache();

    // Evict any live slots belonging to this OS browser, kill their sockets,
    // clear pending commands/reconnecting flags, and stop any active playlist
    // session running on them.
    let evicted_slot_ids: Vec<String> = {
        let mut map = slots.lock().unwrap_or_else(|e| e.into_inner());
        let ids: Vec<String> = map
            .iter()
            .filter(|(_, s)| s.effective_os_id() == browser_id)
            .map(|(id, _)| id.clone())
            .collect();
        for id in &ids {
            map.remove(id);
        }
        ids
    };

    for slot_id in &evicted_slot_ids {
        kill_ws_connection(&ws_connections, slot_id);
    }
    if !evicted_slot_ids.is_empty() {
        if let Ok(mut set) = reconnecting.lock() {
            for slot_id in &evicted_slot_ids {
                set.remove(slot_id);
            }
        }
        if let Ok(mut q) = commands.lock() {
            for slot_id in &evicted_slot_ids {
                q.remove(slot_id);
            }
        }
        crate::playlist_player::stop_for_browser_ids(&app, &evicted_slot_ids);
    }

    crate::browser_profiles::evict(&browser_id);
    emit_browsers_to_ui(
        &app,
        &detected,
        &slots,
        &ext_store,
        &reconnecting,
        &ws_connections,
    );
    Ok(changed)
}

/// Restore a previously dropped browser so PilPod resumes reading from it and
/// shows it across the main page, dock, Sky, and Space again.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn extension_setup_restore(
    app: AppHandle,
    state: State<'_, ActivationStoreHandle>,
    detected: State<'_, DetectedBrowsersState>,
    slots: State<'_, BrowserSlotsMap>,
    ext_store: State<'_, ExtensionInstalledState>,
    reconnecting: State<'_, ReconnectingBrowsersState>,
    ws_connections: State<'_, WsConnectionMap>,
    browser_id: String,
) -> Result<bool, String> {
    let changed = with_store(&state, |store| {
        service::restore_browser(store, &browser_id, now_ms())
    })?;
    invalidate_disk_scan_cache();
    if changed {
        crate::browser_profiles::refresh_one(&browser_id, &HashSet::new());
        emit_browsers_to_ui(
            &app,
            &detected,
            &slots,
            &ext_store,
            &reconnecting,
            &ws_connections,
        );
    }
    Ok(changed)
}

/// User backed out of the guide without installing.
#[tauri::command]
pub fn extension_setup_cancel(
    state: State<'_, ActivationStoreHandle>,
    browser_id: String,
) -> Result<bool, String> {
    with_store(&state, |store| {
        service::cancel_setup(store, &browser_id, now_ms())
    })
}

/// Dismiss (or re-arm) the first-run onboarding gate.
#[tauri::command]
pub fn extension_setup_set_dismissed(
    state: State<'_, ActivationStoreHandle>,
    dismissed: bool,
) -> Result<bool, String> {
    with_store(&state, |store| store.set_onboarding_dismissed(dismissed))
}

/// Dev-lab: start one browser over from scratch.
#[tauri::command]
pub fn extension_setup_reset(
    state: State<'_, ActivationStoreHandle>,
    browser_id: String,
) -> Result<bool, String> {
    invalidate_disk_scan_cache();
    with_store(&state, |store| {
        service::reset_browser(store, &browser_id, now_ms())
    })
}

// ── One-click install across profiles (see `quick_install`) ────────────────

/// The registry route is possible for this browser in this build.
fn registry_available(os_browser_id: &str) -> bool {
    quick_install::registry_extensions_key(os_browser_id).is_some()
        && !std::env::current_exe()
            .map(|p| quick_install::running_packaged(&p))
            .unwrap_or(false)
}

fn caps_for(os_browser_id: &str) -> BrowserCaps {
    let can_install = super::engine::engine_for(os_browser_id).is_some_and(|e| e.can_install());
    let registry_available = registry_available(os_browser_id);
    BrowserCaps {
        can_install,
        registry_available,
        registry_active: registry_available && SystemRegistry.is_registered(os_browser_id),
    }
}

/// The browser's profiles, or one stand-in when it keeps no profile list.
fn profiles_for(
    os_browser_id: &str,
    snapshot: &crate::browser_profiles::ProfilesByBrowser,
) -> Vec<BrowserProfileInfo> {
    match snapshot.get(os_browser_id) {
        Some(list) if !list.is_empty() => list.clone(),
        _ => {
            let companion = match install_probe::InstallState::of(companion_cached(os_browser_id).as_ref()) {
                install_probe::InstallState::NotInstalled => ProfileCompanion::NotInstalled,
                install_probe::InstallState::Disabled => ProfileCompanion::Disabled,
                install_probe::InstallState::Installed => ProfileCompanion::Installed,
            };
            vec![quick_install::fallback_profile(companion)]
        }
    }
}

fn plans_for(picks: &[InstallPick]) -> Vec<BrowserPlan> {
    let snapshot = crate::browser_profiles::snapshot();
    picks
        .iter()
        .filter(|p| !p.profile_dirs.is_empty())
        .map(|p| {
            let profiles = profiles_for(&p.os_browser_id, &snapshot);
            quick_install::plan_browser(&p.os_browser_id, caps_for(&p.os_browser_id), &profiles, &p.profile_dirs)
        })
        .collect()
}

/// Every non-dropped detected browser with its profiles, for the install picker.
/// Browsers that can install the companion first, then by name.
#[tauri::command]
pub fn extension_install_targets(
    state: State<'_, ActivationStoreHandle>,
    detected: State<'_, DetectedBrowsersState>,
) -> Vec<InstallTarget> {
    let dropped: HashSet<String> = state
        .lock()
        .map(|store| {
            store
                .data()
                .browsers
                .iter()
                .filter(|(_, rec)| rec.state.is_dropped())
                .map(|(id, _)| id.clone())
                .collect()
        })
        .unwrap_or_default();
    let snapshot = crate::browser_profiles::snapshot();
    let cached = detected.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut targets: Vec<InstallTarget> = cached
        .into_iter()
        .filter(|d| !dropped.contains(&d.id))
        .map(|d| {
            let caps = caps_for(&d.id);
            InstallTarget {
                icon_url: crate::browser_icon::data_url_for_browser(&d.id),
                can_install: caps.can_install,
                registry_available: caps.registry_available,
                registry_active: caps.registry_active,
                profiles: profiles_for(&d.id, &snapshot),
                display_name: d.display_name,
                os_browser_id: d.id,
            }
        })
        .collect();
    targets.sort_by(|a, b| {
        (!a.can_install, a.display_name.to_lowercase()).cmp(&(!b.can_install, b.display_name.to_lowercase()))
    });
    targets
}

/// What [`extension_install_apply`] would do for these ticks — the picker
/// shows it live, so the user knows before clicking whether every profile
/// will be asked.
#[tauri::command]
pub fn extension_install_preview(picks: Vec<InstallPick>) -> Vec<BrowserPlan> {
    plans_for(&picks)
}

/// Install into the ticked profiles: the registry key where the plan allows it
/// (no browser is opened — it asks on next use), the store page otherwise. Marks each browser as setting up,
/// so the existing handshake flips it to Active once the companion connects.
#[tauri::command]
pub fn extension_install_apply(
    state: State<'_, ActivationStoreHandle>,
    picks: Vec<InstallPick>,
) -> Result<Vec<BrowserResult>, String> {
    invalidate_disk_scan_cache();
    let dropped: HashSet<String> = with_store(&state, |store| {
        store
            .data()
            .browsers
            .iter()
            .filter(|(_, rec)| rec.state.is_dropped())
            .map(|(id, _)| id.clone())
            .collect()
    })?;
    let active_picks: Vec<InstallPick> = picks
        .into_iter()
        .filter(|p| !dropped.contains(&p.os_browser_id))
        .collect();
    let ops = SystemOps;
    let mut results = Vec::new();
    for plan in plans_for(&active_picks) {
        let os_id = plan.os_browser_id.clone();
        let exe = ops.resolve_exe(&os_id);
        let extensions_page = super::engine::engine_for(&os_id).and_then(|e| e.extensions_page);
        let result = quick_install::apply_plan(&plan, &SystemRegistry, extensions_page, |url, dir| {
            let exe = exe
                .as_ref()
                .ok_or_else(|| format!("{os_id} is not installed on this machine"))?;
            ops.open_url_in_profile(exe, url, dir)
        });
        // Anything actually set in motion (registry key written, or a page
        // opened) puts the browser in "setting up", so the existing handshake
        // flips it to Active once the companion connects.
        let started = result.profiles.iter().any(|p| {
            p.ok && !matches!(
                p.action,
                quick_install::ProfileAction::AlreadyInstalled | quick_install::ProfileAction::Unavailable
            )
        });
        if started {
            with_store(&state, |store| {
                store.apply(&os_id, super::ActivationEvent::SetupStarted, now_ms())
            })?;
        }
        results.push(result);
    }
    Ok(results)
}

/// Remove PilPod's registry key for a browser. The browser then uninstalls the
/// registry-installed companion from every profile; store installs stay.
#[tauri::command]
pub fn extension_install_stop_auto(browser_id: String) -> Result<(), String> {
    invalidate_disk_scan_cache();
    SystemRegistry.unregister(&browser_id)
}
