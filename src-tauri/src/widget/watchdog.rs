//! Keeps the chip on screen without the user having to notice it was gone.
//!
//! ## Why this exists
//!
//! The chip used to vanish and stay vanished. The window logic only ran on
//! transitions — toggle, open, close — so anything that happened to the chip
//! *between* transitions was never noticed, and the only cure was turning the
//! widget off and on, which rebuilds the window from scratch. The causes:
//!
//! * **Minimized by the shell.** "Show desktop" (Win+D, or the sliver at the
//!   far right of the taskbar, right next to a bottom-right chip), Win+M and
//!   Aero Shake minimize every window with a minimize box. The chip had one,
//!   and no taskbar button to restore it from. `window.show()` does not
//!   restore a minimized window, so even opening and closing the dashboard
//!   left it gone. (The window is now built non-minimizable, too.)
//! * **Another virtual desktop.** The chip belongs to the desktop it was built
//!   on; switch desktops and it is not there.
//! * **Sleep / display changes.** A transparent WebView2 can come back from
//!   sleep painting nothing, and a monitor can leave with the chip on it.
//! * **A dead renderer.** The window survives, the page does not, and a
//!   transparent window with no page is invisible.
//!
//! ## How
//!
//! A plain thread that looks at the chip every [`TICK`] and, through
//! [`super::health::decide`], takes at most one repair. Every repair goes
//! through the same functions the transitions use (`sync`, `relayout`), so
//! there is still a single code path that puts the chip anywhere. When the
//! widget is off, a tick is one mutex read.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use tauri::{AppHandle, Manager, WebviewWindow};

use super::geometry::{self, Rect};
use super::health::{self, Observation, Repair};
use super::state::WidgetStore;
use super::window;

/// How often to look. Each look is a handful of cheap window queries.
const TICK: Duration = Duration::from_secs(2);

/// A tick that took this much longer than [`TICK`] by the wall clock means the
/// machine was asleep in between.
const SUSPEND_GAP: Duration = Duration::from_secs(20);

/// How long the chip may be on screen without its page checking in before the
/// renderer is presumed dead. The page beats every 10 s; even under Chromium's
/// harshest background throttling (one timer a minute) it stays well inside
/// this.
const HEARTBEAT_STALE: Duration = Duration::from_secs(150);

/// Minimum spacing between two rebuilds, so a cause we cannot fix (a renderer
/// that will not start) costs a rebuild now and then, not one per tick.
const REBUILD_COOLDOWN: Duration = Duration::from_secs(30);

static STARTED: AtomicBool = AtomicBool::new(false);
static LAST_BEAT: Mutex<Option<Instant>> = Mutex::new(None);

/// Called by the widget page (see `widget_heartbeat`). Proof of life.
pub fn note_heartbeat() {
    if let Ok(mut beat) = LAST_BEAT.lock() {
        *beat = Some(Instant::now());
    }
}

fn last_beat() -> Option<Instant> {
    LAST_BEAT.lock().ok().and_then(|b| *b)
}

/// Start the watchdog. Idempotent; called once the app is `Ready`.
pub fn start(app: &AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("pilpod-widget-watchdog".into())
        .spawn(move || run(app));
    if let Err(e) = spawned {
        STARTED.store(false, Ordering::SeqCst);
        log::warn!("[widget] watchdog failed to start: {e}");
    }
}

/// Memory carried from one tick to the next.
struct Tracker {
    last_wall: SystemTime,
    last_areas: Option<Vec<Rect>>,
    /// When the chip was first seen healthy and on screen, this stretch.
    shown_since: Option<Instant>,
    last_rebuild: Option<Instant>,
}

fn run(app: AppHandle) {
    #[cfg(windows)]
    let desktops = vdesk::Desktops::new();

    let mut t = Tracker {
        last_wall: SystemTime::now(),
        last_areas: None,
        shown_since: None,
        last_rebuild: None,
    };

    loop {
        std::thread::sleep(TICK);

        let now_wall = SystemTime::now();
        let resumed = now_wall
            .duration_since(t.last_wall)
            .map(|gap| gap > TICK + SUSPEND_GAP)
            .unwrap_or(false);
        t.last_wall = now_wall;

        let store = app.state::<WidgetStore>();
        if !store.is_enabled() {
            t.shown_since = None;
            continue;
        }

        let should_show = !crate::background::main_is_visible(&app) || store.is_preview();
        let found = window::find(&app);

        let mut o = Observation {
            should_show,
            exists: found.is_some(),
            visible: false,
            minimized: false,
            maximized: false,
            on_screen: true,
            monitors_changed: false,
            off_desktop: false,
            resumed,
            heartbeat_stale: false,
            can_rebuild: t
                .last_rebuild
                .is_none_or(|at| at.elapsed() >= REBUILD_COOLDOWN),
        };

        if let Some(w) = &found {
            o.visible = w.is_visible().unwrap_or(true);
            o.minimized = w.is_minimized().unwrap_or(false);
            o.maximized = w.is_maximized().unwrap_or(false);

            let areas = window::work_areas(w);
            if !areas.is_empty() {
                o.monitors_changed = t.last_areas.as_ref().is_some_and(|prev| *prev != areas);
                t.last_areas = Some(areas.clone());
            }
            if let Some(rect) = window_rect(w) {
                o.on_screen = geometry::is_reachable(&areas, rect);
            }

            #[cfg(windows)]
            if let (Some(d), Ok(hwnd)) = (&desktops, w.hwnd()) {
                o.off_desktop = should_show && d.on_current(hwnd) == Some(false);
            }
        }

        let healthy_on_screen =
            o.exists && should_show && o.visible && !o.minimized && !o.maximized;
        if healthy_on_screen {
            let since = *t.shown_since.get_or_insert_with(Instant::now);
            o.heartbeat_stale = since.elapsed() >= HEARTBEAT_STALE
                && last_beat().is_none_or(|b| b.elapsed() >= HEARTBEAT_STALE);
        } else {
            t.shown_since = None;
        }

        let repair = health::decide(o);
        if repair == Repair::None {
            continue;
        }
        log::info!("[widget] watchdog: {repair:?} ({o:?})");

        let result = match repair {
            Repair::None => Ok(()),
            Repair::Sync => window::sync(&app),
            Repair::Relayout => window::relayout(&app),
            Repair::FollowDesktop => {
                #[cfg(windows)]
                let moved = match (&desktops, found.as_ref().and_then(|w| w.hwnd().ok())) {
                    (Some(d), Some(hwnd)) => d.follow_foreground(hwnd),
                    _ => false,
                };
                #[cfg(not(windows))]
                let moved = false;
                if moved {
                    Ok(())
                } else {
                    t.last_rebuild = Some(Instant::now());
                    window::rebuild(&app)
                }
            }
            Repair::Rebuild => {
                t.last_rebuild = Some(Instant::now());
                window::rebuild(&app)
            }
        };
        if matches!(repair, Repair::Rebuild | Repair::FollowDesktop) {
            t.shown_since = None;
        }
        if let Err(e) = result {
            log::warn!("[widget] watchdog repair {repair:?} failed: {e}");
        }
    }
}

fn window_rect(w: &WebviewWindow) -> Option<Rect> {
    let pos = w.outer_position().ok()?;
    let size = w.outer_size().ok()?;
    Some(Rect {
        x: pos.x,
        y: pos.y,
        w: size.width as i32,
        h: size.height as i32,
    })
}

/// The documented `IVirtualDesktopManager`: ask which desktop a window is on,
/// and move one of our own windows to another.
#[cfg(windows)]
mod vdesk {
    use windows::core::GUID;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Shell::{IVirtualDesktopManager, VirtualDesktopManager};
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    pub struct Desktops(IVirtualDesktopManager);

    impl Desktops {
        /// Must be created on the thread that uses it. `None` on systems
        /// without virtual desktops; the check is then simply skipped.
        pub fn new() -> Option<Self> {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_ALL)
                    .ok()
                    .map(Self)
            }
        }

        /// `Some(false)` only when the OS positively says the window is on a
        /// different desktop; any failure is "don't know".
        pub fn on_current(&self, hwnd: HWND) -> Option<bool> {
            unsafe {
                self.0
                    .IsWindowOnCurrentVirtualDesktop(hwnd)
                    .ok()
                    .map(|b| b.as_bool())
            }
        }

        /// Move `hwnd` to the desktop of whatever the user is looking at.
        /// `false` when that desktop cannot be determined (the caller rebuilds
        /// the chip instead, which lands it on the current desktop).
        pub fn follow_foreground(&self, hwnd: HWND) -> bool {
            unsafe {
                let fg = GetForegroundWindow();
                if fg.0.is_null() {
                    return false;
                }
                let Ok(id) = self.0.GetWindowDesktopId(fg) else {
                    return false;
                };
                if id == GUID::zeroed() {
                    return false;
                }
                self.0.MoveWindowToDesktop(hwnd, &id).is_ok()
            }
        }
    }
}
