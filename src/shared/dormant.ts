import { listen } from "@tauri-apps/api/event";

/**
 * Dormancy: the dashboard doing nothing while nobody can see it.
 *
 * With the floating widget on, the dashboard is hidden rather than closed
 * (see `background::hide_main`). Hiding a window does not tell its webview
 * anything: the page still believes it is visible, so every animation keeps
 * running and every browser update is still rendered — into a window that is
 * not on screen. That was a steady GPU and CPU cost for the whole time PilPod
 * sat behind its chip.
 *
 * Rust therefore says so explicitly (`dashboard://visible`), and while the
 * dashboard is away:
 *   * CSS animations are paused (`html[data-pilpod-dormant]` in `index.css`);
 *   * `useBrowsers` keeps the newest payload aside instead of rendering it;
 *   * the wallpaper auto-switch timer skips its turn.
 * On return the newest payload is applied at once, so the dashboard is
 * current from its first frame.
 *
 * ## It can only fail awake
 *
 * Dormancy is entered by exactly one thing — Rust reporting the window
 * hidden — and left by any of several: Rust reporting it shown, the window
 * gaining focus, or any pointer or key press. A user who can click the
 * dashboard is looking at it, so a lost event can never leave it frozen; the
 * worst case is a dashboard that stays live while hidden, which is simply
 * how it behaved before this existed.
 *
 * Only the main window ever goes dormant. Everywhere else `isDormant()` is
 * always false and nothing here does anything.
 */

/** `bool` payload — mirrors `EVT_DASHBOARD_VISIBLE` in `background/mod.rs`. */
export const DASHBOARD_VISIBLE_EVENT = "dashboard://visible";

type WakeListener = () => void;

export type DormancyStore = {
  isDormant: () => boolean;
  set: (dormant: boolean) => void;
  /** Run `listener` every time dormancy ends. Returns the unsubscribe. */
  onWake: (listener: WakeListener) => () => void;
};

/**
 * The state machine on its own, with its one side effect injected — so it can
 * be tested without a DOM or a Tauri runtime.
 */
export function createDormancyStore(
  onChange?: (dormant: boolean) => void,
): DormancyStore {
  let dormant = false;
  const listeners = new Set<WakeListener>();

  return {
    isDormant: () => dormant,
    set(next) {
      if (next === dormant) return;
      dormant = next;
      onChange?.(next);
      if (next) return;
      // Copy first: a listener may unsubscribe (or subscribe) while running.
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch (err) {
          // One broken listener must not keep the others asleep.
          console.error("[dormant] wake listener failed:", err);
        }
      }
    },
    onWake(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const store = createDormancyStore((dormant) => {
  const root = document.documentElement;
  if (dormant) root.dataset.pilpodDormant = "1";
  else delete root.dataset.pilpodDormant;
});

export const isDormant = store.isDormant;
export const onWake = store.onWake;

let started = false;

/**
 * Start following the dashboard's visibility. Call once, in the main window
 * only. Safe to call again (it does nothing the second time).
 */
export function initDormancy(): void {
  if (started) return;
  started = true;

  const wake = () => store.set(false);

  void listen<boolean>(DASHBOARD_VISIBLE_EVENT, (event) => {
    // Anything but an explicit `false` means "on screen".
    store.set(event.payload === false);
  }).catch(() => {
    /* not running under Tauri (plain browser dev) — never dormant */
  });

  // The failsafes described above. Capture phase, so they run before any
  // handler that might act on stale data.
  window.addEventListener("focus", wake);
  document.addEventListener("pointerdown", wake, true);
  document.addEventListener("keydown", wake, true);
}
