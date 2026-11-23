//! What the chip *should* look like versus what the OS says it looks like, and
//! the one repair that closes the gap.
//!
//! Pure on purpose, like [`super::geometry`]: the watchdog gathers an
//! [`Observation`] from the live window, hands it in here, and carries out the
//! [`Repair`] that comes back. Every way the chip has been seen to vanish is a
//! row in the tests below, so none of them can quietly come back.

/// One look at the chip, taken by the watchdog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Observation {
    /// Widget enabled, and either the dashboard is away or the settings
    /// preview is holding the chip up.
    pub should_show: bool,
    /// The widget window exists at all.
    pub exists: bool,
    /// `IsWindowVisible` — the OS's answer, not tao's cached flag.
    pub visible: bool,
    /// `IsIconic`. "Show desktop", Win+M and Aero Shake used to do this, and a
    /// chip has no taskbar button to restore it from.
    pub minimized: bool,
    pub maximized: bool,
    /// The window overlaps at least one monitor's work area.
    pub on_screen: bool,
    /// The set of work areas differs from the previous tick.
    pub monitors_changed: bool,
    /// The OS says the chip lives on a virtual desktop other than the one the
    /// user is looking at.
    pub off_desktop: bool,
    /// Wall-clock time jumped far past the tick interval: the machine slept.
    pub resumed: bool,
    /// The chip has been on screen for a while and its page has not checked
    /// in: the renderer is gone and the transparent window paints nothing.
    pub heartbeat_stale: bool,
    /// Enough time has passed since the last rebuild to allow another one.
    pub can_rebuild: bool,
}

impl Observation {
    /// A healthy chip that should be on screen. Tests start from this and
    /// break one thing at a time.
    #[cfg(test)]
    pub const HEALTHY: Observation = Observation {
        should_show: true,
        exists: true,
        visible: true,
        minimized: false,
        maximized: false,
        on_screen: true,
        monitors_changed: false,
        off_desktop: false,
        resumed: false,
        heartbeat_stale: false,
        can_rebuild: true,
    };
}

/// The single action the watchdog takes on a tick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Repair {
    None,
    /// Re-run the normal reconcile (`window::sync`): show, un-minimize,
    /// re-assert topmost — or hide, when the chip is up but should not be.
    Sync,
    /// Re-run placement against the current monitors.
    Relayout,
    /// Bring the chip to the virtual desktop the user is on.
    FollowDesktop,
    /// Throw the webview away and build a fresh one — exactly what turning the
    /// widget off and on again did by hand.
    Rebuild,
}

pub fn decide(o: Observation) -> Repair {
    if !o.exists {
        // Enabled and due on screen, but there is no window: build it. When
        // it is not due, the next `sync` from a real transition builds it.
        return if o.should_show { Repair::Sync } else { Repair::None };
    }

    // After sleep the GPU process behind a transparent WebView2 is often gone,
    // and the chip comes back as an invisible window that still reports
    // itself visible. Nothing observable distinguishes that from a healthy
    // chip, so every wake-up gets a fresh one — hidden or not, so the next
    // time it is needed it is already sound.
    if o.resumed && o.can_rebuild {
        return Repair::Rebuild;
    }

    if !o.should_show {
        // The dashboard is in front. A chip still showing is a transition
        // that lost a race; `sync` puts it away again.
        return if o.visible && !o.minimized {
            Repair::Sync
        } else {
            Repair::None
        };
    }

    if o.minimized || o.maximized || !o.visible {
        return Repair::Sync;
    }
    if o.off_desktop {
        return Repair::FollowDesktop;
    }
    if o.heartbeat_stale && o.can_rebuild {
        return Repair::Rebuild;
    }
    if !o.on_screen || o.monitors_changed {
        return Repair::Relayout;
    }
    Repair::None
}

#[cfg(test)]
mod tests {
    use super::*;

    const OK: Observation = Observation::HEALTHY;

    #[test]
    fn a_healthy_chip_is_left_alone() {
        assert_eq!(decide(OK), Repair::None);
    }

    #[test]
    fn a_minimized_chip_is_brought_back() {
        // "Show desktop" / Win+M: the chip used to stay minimized forever.
        let o = Observation { minimized: true, ..OK };
        assert_eq!(decide(o), Repair::Sync);
    }

    #[test]
    fn a_maximized_chip_is_brought_back() {
        let o = Observation { maximized: true, ..OK };
        assert_eq!(decide(o), Repair::Sync);
    }

    #[test]
    fn a_hidden_chip_that_should_show_is_shown() {
        let o = Observation { visible: false, ..OK };
        assert_eq!(decide(o), Repair::Sync);
    }

    #[test]
    fn a_missing_window_is_built_only_when_it_is_due() {
        let o = Observation { exists: false, ..OK };
        assert_eq!(decide(o), Repair::Sync);
        let o = Observation { exists: false, should_show: false, ..OK };
        assert_eq!(decide(o), Repair::None);
    }

    #[test]
    fn a_chip_showing_over_the_dashboard_is_put_away() {
        let o = Observation { should_show: false, ..OK };
        assert_eq!(decide(o), Repair::Sync);
        let o = Observation { should_show: false, visible: false, ..OK };
        assert_eq!(decide(o), Repair::None);
    }

    #[test]
    fn a_minimized_chip_is_not_touched_while_the_dashboard_is_up() {
        // It will be restored by the `sync` that runs when the dashboard goes.
        let o = Observation { should_show: false, minimized: true, ..OK };
        assert_eq!(decide(o), Repair::None);
    }

    #[test]
    fn waking_from_sleep_rebuilds_the_webview() {
        let o = Observation { resumed: true, ..OK };
        assert_eq!(decide(o), Repair::Rebuild);
        // Also while hidden behind the dashboard.
        let o = Observation { resumed: true, should_show: false, visible: false, ..OK };
        assert_eq!(decide(o), Repair::Rebuild);
    }

    #[test]
    fn rebuilds_respect_the_cooldown() {
        let o = Observation { resumed: true, can_rebuild: false, ..OK };
        assert_eq!(decide(o), Repair::None);
        let o = Observation { heartbeat_stale: true, can_rebuild: false, ..OK };
        assert_eq!(decide(o), Repair::None);
    }

    #[test]
    fn a_silent_renderer_is_replaced() {
        let o = Observation { heartbeat_stale: true, ..OK };
        assert_eq!(decide(o), Repair::Rebuild);
    }

    #[test]
    fn a_chip_on_another_virtual_desktop_follows_the_user() {
        let o = Observation { off_desktop: true, ..OK };
        assert_eq!(decide(o), Repair::FollowDesktop);
    }

    #[test]
    fn off_screen_or_new_monitors_trigger_a_relayout() {
        let o = Observation { on_screen: false, ..OK };
        assert_eq!(decide(o), Repair::Relayout);
        let o = Observation { monitors_changed: true, ..OK };
        assert_eq!(decide(o), Repair::Relayout);
    }

    #[test]
    fn showing_comes_before_moving() {
        // Hidden *and* off-screen: `sync` → `show` re-places it anyway.
        let o = Observation { visible: false, on_screen: false, ..OK };
        assert_eq!(decide(o), Repair::Sync);
    }
}
