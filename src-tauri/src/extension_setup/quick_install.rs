//! One-click companion install, per browser profile.
//!
//! The user ticks the profiles they want; this module decides *how* each one
//! gets the companion, then does it.
//!
//! # Two routes
//!
//! * **Registry (Chrome only).** `HKCU\Software\Google\Chrome\Extensions\<id>`
//!   with `update_url` = the Chrome Web Store. Chrome downloads the extension,
//!   installs it switched off and asks the user to enable it. PilPod does **not**
//!   open the browser for this: Chrome watches the key while running and reads
//!   it at startup, so the prompt is waiting whenever the user next opens it. Chromium creates
//!   that registry provider **once per profile** and shows the prompt per
//!   profile, so the key reaches *every* profile of the browser. It is used only
//!   when that is what the user asked for: every profile that would receive it
//!   is ticked (or the key is already there).
//! * **Store page.** Open the listing in each ticked profile
//!   (`--profile-directory`); the user clicks "Add to Chrome" there. Precise,
//!   one click per profile, works in every Chromium browser.
//!
//! Why Chrome only: Chromium reads the per-user key for Chrome's own path
//! (`external_registry_loader_win.cc`). Edge documents only the machine-wide key
//! (admin rights, every Windows user); other forks are untested. They use the
//! store page until verified — add them to [`registry_extensions_key`] then.
//!
//! A profile where the user once *removed* a registry-installed copy is
//! remembered by Chrome and never gets it from the registry again, so it always
//! uses the store page (see `install_probe::external_uninstall_recorded`).
//!
//! The planner is pure and tested; the registry and the browser launch sit
//! behind [`RegistryOps`] and `launcher::BrowserOps`.

use serde::{Deserialize, Serialize};

use crate::browser_profiles::{BrowserProfileInfo, ProfileCompanion};

use super::config;

/// Chrome Web Store update URL — the only `update_url` Chrome accepts on Windows.
pub const CWS_UPDATE_URL: &str = "https://clients2.google.com/service/update2/crx";

/// PilPod's own record of which browsers it registered (`HKCU`, one value per
/// OS browser id) — so a support check or a future cleanup can tell PilPod's
/// key from one someone else wrote.
///
/// Deliberately **not** used by an NSIS uninstall hook: Tauri's installer runs
/// the old uninstaller (hooks included) on a manual reinstall, so deleting the
/// browser key there would strip the companion from every profile on reinstall.
/// Removal is the in-app "Stop one-click" action instead.
pub const PILPOD_MARKER_KEY: &str = r"Software\PilPod\CompanionAutoInstall";

/// `HKCU` key holding external extensions for a browser, when PilPod may use it.
pub fn registry_extensions_key(os_browser_id: &str) -> Option<&'static str> {
    match os_browser_id {
        "chrome" => Some(r"Software\Google\Chrome\Extensions"),
        _ => None,
    }
}

// ── DTOs ────────────────────────────────────────────────────────────────────

/// What the user ticked for one browser.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPick {
    pub os_browser_id: String,
    /// Profile folders (`BrowserProfileInfo::dir`).
    pub profile_dirs: Vec<String>,
}

/// How one browser is handled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallRoute {
    Registry,
    StorePage,
}

/// What happens in one ticked profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProfileAction {
    /// Registry route: nothing is opened; the browser asks to enable it the
    /// next time this profile is open.
    EnablePrompt,
    /// The store listing opens in this profile.
    StorePage,
    /// Installed but switched off: the browser's extensions page opens here.
    ExtensionsPage,
    /// Already installed and on — nothing to do.
    AlreadyInstalled,
    /// This browser cannot install the companion.
    Unavailable,
}

/// What a browser can do, gathered before planning.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BrowserCaps {
    /// Can install a Chrome Web Store item at all (`engine::can_install`).
    pub can_install: bool,
    /// The registry route may be used here (known key, not an MSIX build).
    pub registry_available: bool,
    /// PilPod's key is already in place for this browser.
    pub registry_active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePlan {
    pub dir: String,
    pub name: String,
    pub action: ProfileAction,
}

/// The plan for one browser, also what the picker previews.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserPlan {
    pub os_browser_id: String,
    pub route: InstallRoute,
    /// Unticked profiles that would also get the prompt — the reason the
    /// registry route was not used. Empty when it was, or was never possible.
    pub registry_blocked_by: Vec<String>,
    /// Ticked profiles, in the browser's order.
    pub profiles: Vec<ProfilePlan>,
}

/// Outcome for one profile after [`apply_plan`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileResult {
    pub dir: String,
    pub name: String,
    pub action: ProfileAction,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserResult {
    pub os_browser_id: String,
    pub route: InstallRoute,
    /// Set when the registry write failed (nothing was opened instead).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub registry_error: Option<String>,
    pub profiles: Vec<ProfileResult>,
}

/// One browser in the picker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallTarget {
    pub os_browser_id: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    pub can_install: bool,
    pub registry_available: bool,
    pub registry_active: bool,
    pub profiles: Vec<BrowserProfileInfo>,
}

// ── Planning (pure) ─────────────────────────────────────────────────────────

/// Would the registry key make this profile install the companion?
fn registry_reaches(p: &BrowserProfileInfo) -> bool {
    p.companion == ProfileCompanion::NotInstalled
}

/// Decide how the ticked profiles of one browser get the companion.
pub fn plan_browser(
    os_browser_id: &str,
    caps: BrowserCaps,
    profiles: &[BrowserProfileInfo],
    picked_dirs: &[String],
) -> BrowserPlan {
    let ticked: Vec<&BrowserProfileInfo> = profiles
        .iter()
        .filter(|p| picked_dirs.contains(&p.dir))
        .collect();

    let ticked_needing_install = ticked.iter().any(|p| registry_reaches(p));
    let unticked_reached: Vec<String> = profiles
        .iter()
        .filter(|p| registry_reaches(p) && !picked_dirs.contains(&p.dir))
        .map(|p| p.name.clone())
        .collect();

    let registry_possible = caps.can_install && caps.registry_available;
    // Already registered: the other profiles have been asked already, so the
    // key costs nothing more. Otherwise only if nobody unticked gets asked.
    let use_registry = registry_possible
        && ticked_needing_install
        && (caps.registry_active || unticked_reached.is_empty());

    let plans = ticked
        .iter()
        .map(|p| {
            let action = if !caps.can_install {
                ProfileAction::Unavailable
            } else {
                match p.companion {
                    ProfileCompanion::Installed => ProfileAction::AlreadyInstalled,
                    ProfileCompanion::Disabled => ProfileAction::ExtensionsPage,
                    ProfileCompanion::NotInstalled if use_registry => ProfileAction::EnablePrompt,
                    ProfileCompanion::NotInstalled | ProfileCompanion::Removed => {
                        ProfileAction::StorePage
                    }
                }
            };
            ProfilePlan {
                dir: p.dir.clone(),
                name: p.name.clone(),
                action,
            }
        })
        .collect();

    BrowserPlan {
        os_browser_id: os_browser_id.to_string(),
        route: if use_registry {
            InstallRoute::Registry
        } else {
            InstallRoute::StorePage
        },
        registry_blocked_by: if registry_possible && ticked_needing_install && !use_registry {
            unticked_reached
        } else {
            Vec::new()
        },
        profiles: plans,
    }
}

/// A browser PilPod found no profile list for (no `Local State`): treat it as
/// one profile, opened without `--profile-directory`.
pub fn fallback_profile(companion: ProfileCompanion) -> BrowserProfileInfo {
    BrowserProfileInfo {
        dir: String::new(),
        name: "Default".to_string(),
        email: None,
        account_name: None,
        avatar_key: None,
        color: None,
        last_used: true,
        open: false,
        companion,
        browser_id: None,
        link: None,
        can_launch: false,
    }
}

// ── Doing it ────────────────────────────────────────────────────────────────

/// The registry, behind a seam so [`apply_plan`] is testable.
pub trait RegistryOps {
    /// PilPod's key for this browser is present.
    fn is_registered(&self, os_browser_id: &str) -> bool;
    /// Write the key (and PilPod's marker).
    fn register(&self, os_browser_id: &str) -> Result<(), String>;
    /// Remove the key (and PilPod's marker). The browser then uninstalls the
    /// registry-installed copy from every profile.
    fn unregister(&self, os_browser_id: &str) -> Result<(), String>;
}

/// URL to open for an action, or `None` when nothing is opened. The registry
/// route opens nothing — the browser shows its own prompt when next used.
pub fn url_for(action: ProfileAction, extensions_page: Option<&str>) -> Option<String> {
    match action {
        ProfileAction::EnablePrompt => None,
        ProfileAction::StorePage => Some(config::store_listing_url()),
        ProfileAction::ExtensionsPage => Some(match extensions_page {
            Some(page) => config::extension_detail_url(page),
            // No known deep link: the store page offers "Enable" too.
            None => config::store_listing_url(),
        }),
        ProfileAction::AlreadyInstalled | ProfileAction::Unavailable => None,
    }
}

/// Carry out a plan: write the registry key if the plan says so (no browser is
/// opened for that), then open the store / extensions page where needed.
///
/// A failed registry write is reported on each affected profile — it does
/// **not** fall back to opening store pages, because the user chose an
/// install that leaves the browser alone. They can retry or use the store
/// page deliberately.
pub fn apply_plan(
    plan: &BrowserPlan,
    registry: &dyn RegistryOps,
    extensions_page: Option<&str>,
    mut launch: impl FnMut(&str, Option<&str>) -> Result<(), String>,
) -> BrowserResult {
    let mut registry_error = None;
    if plan.route == InstallRoute::Registry {
        if let Err(e) = registry.register(&plan.os_browser_id) {
            registry_error = Some(e);
        }
    }

    let profiles = plan
        .profiles
        .iter()
        .map(|p| {
            let action = p.action;
            if action == ProfileAction::EnablePrompt {
                if let Some(e) = &registry_error {
                    return ProfileResult {
                        dir: p.dir.clone(),
                        name: p.name.clone(),
                        action,
                        ok: false,
                        error: Some(e.clone()),
                    };
                }
            }
            let (ok, error) = match url_for(action, extensions_page) {
                None => (true, None),
                Some(url) => {
                    let dir = (!p.dir.is_empty()).then_some(p.dir.as_str());
                    match launch(&url, dir) {
                        Ok(()) => (true, None),
                        Err(e) => (false, Some(e)),
                    }
                }
            };
            ProfileResult {
                dir: p.dir.clone(),
                name: p.name.clone(),
                action,
                ok,
                error,
            }
        })
        .collect();

    BrowserResult {
        os_browser_id: plan.os_browser_id.clone(),
        route: plan.route,
        registry_error,
        profiles,
    }
}

/// Is this process running from an MSIX package? Packaged apps write `HKCU`
/// into a private, virtualized hive that browsers never see, so the registry
/// route must not be offered there. MSIX apps run from `…\WindowsApps\…`.
pub fn running_packaged(exe: &std::path::Path) -> bool {
    exe.components().any(|c| {
        c.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case("WindowsApps")
    })
}

// ── Windows registry ────────────────────────────────────────────────────────

/// The real registry (`HKCU`, via `winreg`).
pub struct SystemRegistry;

#[cfg(windows)]
impl RegistryOps for SystemRegistry {
    fn is_registered(&self, os_browser_id: &str) -> bool {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let Some(base) = registry_extensions_key(os_browser_id) else {
            return false;
        };
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(format!(r"{base}\{}", config::EXTENSION_ID))
            .and_then(|k| k.get_value::<String, _>("update_url"))
            .is_ok_and(|u| u == CWS_UPDATE_URL)
    }

    fn register(&self, os_browser_id: &str) -> Result<(), String> {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let base = registry_extensions_key(os_browser_id)
            .ok_or_else(|| format!("{os_browser_id} has no registry install route"))?;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(format!(r"{base}\{}", config::EXTENSION_ID))
            .map_err(|e| format!("could not create the registry key: {e}"))?;
        key.set_value("update_url", &CWS_UPDATE_URL.to_string())
            .map_err(|e| format!("could not write update_url: {e}"))?;
        // Best effort: without the marker only the uninstaller's cleanup is lost.
        if let Ok((marker, _)) = hkcu.create_subkey(PILPOD_MARKER_KEY) {
            let _ = marker.set_value(os_browser_id, &1u32);
        }
        Ok(())
    }

    fn unregister(&self, os_browser_id: &str) -> Result<(), String> {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let base = registry_extensions_key(os_browser_id)
            .ok_or_else(|| format!("{os_browser_id} has no registry install route"))?;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        match hkcu.delete_subkey_all(format!(r"{base}\{}", config::EXTENSION_ID)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("could not remove the registry key: {e}")),
        }
        if let Ok(marker) = hkcu.open_subkey_with_flags(PILPOD_MARKER_KEY, winreg::enums::KEY_SET_VALUE) {
            let _ = marker.delete_value(os_browser_id);
        }
        Ok(())
    }
}

#[cfg(not(windows))]
impl RegistryOps for SystemRegistry {
    fn is_registered(&self, _os_browser_id: &str) -> bool {
        false
    }
    fn register(&self, _os_browser_id: &str) -> Result<(), String> {
        Err("registry install is Windows-only".into())
    }
    fn unregister(&self, _os_browser_id: &str) -> Result<(), String> {
        Ok(())
    }
}

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use ProfileAction::*;
    use ProfileCompanion as C;

    fn profile(dir: &str, companion: C) -> BrowserProfileInfo {
        BrowserProfileInfo {
            dir: dir.into(),
            name: format!("N-{dir}"),
            can_launch: true,
            ..fallback_profile(companion)
        }
    }

    fn chrome() -> BrowserCaps {
        BrowserCaps {
            can_install: true,
            registry_available: true,
            registry_active: false,
        }
    }

    fn picks(dirs: &[&str]) -> Vec<String> {
        dirs.iter().map(|d| d.to_string()).collect()
    }

    fn actions(plan: &BrowserPlan) -> Vec<(&str, ProfileAction)> {
        plan.profiles.iter().map(|p| (p.dir.as_str(), p.action)).collect()
    }

    #[test]
    fn registry_when_every_profile_it_reaches_is_ticked() {
        let ps = [
            profile("Default", C::NotInstalled),
            profile("Profile 2", C::NotInstalled),
            profile("Profile 3", C::Installed), // already has it: not reached
            profile("Profile 4", C::Removed),   // Chrome won't reinstall: not reached
        ];
        let plan = plan_browser("chrome", chrome(), &ps, &picks(&["Default", "Profile 2", "Profile 4"]));
        assert_eq!(plan.route, InstallRoute::Registry);
        assert!(plan.registry_blocked_by.is_empty());
        assert_eq!(
            actions(&plan),
            [("Default", EnablePrompt), ("Profile 2", EnablePrompt), ("Profile 4", StorePage)]
        );
    }

    #[test]
    fn subset_uses_store_page_and_names_who_would_also_be_asked() {
        let ps = [
            profile("Default", C::NotInstalled),
            profile("Profile 2", C::NotInstalled),
            profile("Profile 3", C::NotInstalled),
        ];
        let plan = plan_browser("chrome", chrome(), &ps, &picks(&["Profile 2"]));
        assert_eq!(plan.route, InstallRoute::StorePage);
        assert_eq!(plan.registry_blocked_by, ["N-Default", "N-Profile 3"]);
        assert_eq!(actions(&plan), [("Profile 2", StorePage)]);
    }

    #[test]
    fn existing_key_keeps_registry_route_for_a_subset() {
        let ps = [profile("Default", C::NotInstalled), profile("Profile 2", C::NotInstalled)];
        let caps = BrowserCaps { registry_active: true, ..chrome() };
        let plan = plan_browser("chrome", caps, &ps, &picks(&["Profile 2"]));
        assert_eq!(plan.route, InstallRoute::Registry);
        assert_eq!(actions(&plan), [("Profile 2", EnablePrompt)]);
    }

    #[test]
    fn browsers_without_registry_route_always_use_store_page() {
        let ps = [profile("Default", C::NotInstalled)];
        let edge = BrowserCaps { registry_available: false, ..chrome() };
        let plan = plan_browser("msedge", edge, &ps, &picks(&["Default"]));
        assert_eq!(plan.route, InstallRoute::StorePage);
        // Not "blocked by" anyone: the registry was never an option.
        assert!(plan.registry_blocked_by.is_empty());
        assert_eq!(actions(&plan), [("Default", StorePage)]);
    }

    #[test]
    fn installed_disabled_and_unsupported_profiles() {
        let ps = [
            profile("Default", C::Installed),
            profile("Profile 2", C::Disabled),
        ];
        let plan = plan_browser("chrome", chrome(), &ps, &picks(&["Default", "Profile 2"]));
        // Nothing needs installing → no registry write.
        assert_eq!(plan.route, InstallRoute::StorePage);
        assert_eq!(actions(&plan), [("Default", AlreadyInstalled), ("Profile 2", ExtensionsPage)]);

        let firefox = BrowserCaps::default();
        let plan = plan_browser("firefox", firefox, &[profile("p", C::NotInstalled)], &picks(&["p"]));
        assert_eq!(actions(&plan), [("p", Unavailable)]);
    }

    #[test]
    fn unknown_dirs_are_ignored_and_order_follows_the_browser() {
        let ps = [profile("Default", C::NotInstalled), profile("Profile 2", C::NotInstalled)];
        let plan = plan_browser("chrome", chrome(), &ps, &picks(&["Profile 2", "Nope", "Default"]));
        assert_eq!(actions(&plan), [("Default", EnablePrompt), ("Profile 2", EnablePrompt)]);
    }

    #[derive(Default)]
    struct MockRegistry {
        fail: bool,
        written: RefCell<Vec<String>>,
    }
    impl RegistryOps for MockRegistry {
        fn is_registered(&self, id: &str) -> bool {
            self.written.borrow().iter().any(|w| w == id)
        }
        fn register(&self, id: &str) -> Result<(), String> {
            if self.fail {
                return Err("access denied".into());
            }
            self.written.borrow_mut().push(id.to_string());
            Ok(())
        }
        fn unregister(&self, id: &str) -> Result<(), String> {
            self.written.borrow_mut().retain(|w| w != id);
            Ok(())
        }
    }

    #[test]
    fn apply_writes_key_silently_and_opens_only_pages_that_need_a_click() {
        let ps = [
            profile("Default", C::NotInstalled),
            profile("Profile 2", C::Disabled),
            profile("Profile 3", C::Removed),
        ];
        let plan = plan_browser("chrome", chrome(), &ps, &picks(&["Default", "Profile 2", "Profile 3"]));
        let reg = MockRegistry::default();
        let mut launched: Vec<(String, Option<String>)> = Vec::new();
        let res = apply_plan(&plan, &reg, Some("chrome://extensions"), |url, dir| {
            launched.push((url.to_string(), dir.map(str::to_string)));
            Ok(())
        });
        assert_eq!(*reg.written.borrow(), ["chrome"]);
        assert_eq!(res.route, InstallRoute::Registry);
        assert!(res.profiles.iter().all(|p| p.ok));
        // "Default" (registry) opens nothing; only the other two pages open.
        assert_eq!(res.profiles[0].action, EnablePrompt);
        assert_eq!(
            launched,
            [
                (
                    format!("chrome://extensions/?id={}", config::EXTENSION_ID),
                    Some("Profile 2".to_string())
                ),
                (config::store_listing_url(), Some("Profile 3".to_string())),
            ]
        );
    }

    #[test]
    fn failed_registry_write_is_reported_and_opens_nothing() {
        let ps = [profile("Default", C::NotInstalled)];
        let plan = plan_browser("chrome", chrome(), &ps, &picks(&["Default"]));
        let reg = MockRegistry { fail: true, ..Default::default() };
        let res = apply_plan(&plan, &reg, None, |_, _| panic!("must not open the browser"));
        assert_eq!(res.route, InstallRoute::Registry);
        assert_eq!(res.registry_error.as_deref(), Some("access denied"));
        assert!(!res.profiles[0].ok);
        assert_eq!(res.profiles[0].error.as_deref(), Some("access denied"));
    }

    #[test]
    fn launch_errors_are_reported_per_profile_and_root_profiles_get_no_flag() {
        let plan = plan_browser(
            "opera",
            BrowserCaps { can_install: true, ..Default::default() },
            &[fallback_profile(C::NotInstalled)],
            &picks(&[""]),
        );
        let mut dirs = Vec::new();
        let res = apply_plan(&plan, &MockRegistry::default(), None, |_, dir| {
            dirs.push(dir.map(str::to_string));
            Err("no exe".into())
        });
        assert_eq!(dirs, [None]);
        assert!(!res.profiles[0].ok);
        assert_eq!(res.profiles[0].error.as_deref(), Some("no exe"));
    }

    #[test]
    fn registry_route_is_chrome_only_for_now() {
        assert_eq!(registry_extensions_key("chrome"), Some(r"Software\Google\Chrome\Extensions"));
        for other in ["msedge", "brave", "vivaldi", "opera", "firefox"] {
            assert_eq!(registry_extensions_key(other), None, "{other}");
        }
    }

    #[test]
    fn msix_builds_are_detected_by_install_folder() {
        use std::path::Path;
        assert!(running_packaged(Path::new(
            r"C:\Program Files\WindowsApps\PilPod_1.0.0.0_x64__abc\pilpod.exe".replace('\\', "/").as_str()
        )));
        assert!(!running_packaged(Path::new("/c/Users/T14/AppData/Local/PilPod/pilpod.exe")));
    }

    #[test]
    fn registry_only_plan_launches_nothing() {
        let ps = [profile("Default", C::NotInstalled), profile("Profile 2", C::NotInstalled)];
        let plan = plan_browser("chrome", chrome(), &ps, &picks(&["Default", "Profile 2"]));
        let reg = MockRegistry::default();
        let res = apply_plan(&plan, &reg, None, |_, _| panic!("must not open the browser"));
        assert_eq!(*reg.written.borrow(), ["chrome"]);
        assert!(res.profiles.iter().all(|p| p.ok && p.action == EnablePrompt));
    }

    #[test]
    fn plan_serializes_camel_case() {
        let ps = [profile("Default", C::NotInstalled)];
        let v = serde_json::to_value(plan_browser("chrome", chrome(), &ps, &picks(&["Default"]))).unwrap();
        assert_eq!(v["route"], "registry");
        assert_eq!(v["osBrowserId"], "chrome");
        assert_eq!(v["profiles"][0]["action"], "enablePrompt");
        assert!(v["registryBlockedBy"].as_array().unwrap().is_empty());
    }
}
