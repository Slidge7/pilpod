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
 * ## Which windows
 *
 * The dashboard (hidden behind the chip, `dashboard://visible`) and PilPod Sky
 * (minimised, `sky://visible`, so Space stops drawing). Each window follows only
 * its own event. In every other window `isDormant()` is always false and
 * nothing here does anything.
 */

/** `bool` payload — mirrors `EVT_DASHBOARD_VISIBLE` in `background/mod.rs`. */
export const DASHBOARD_VISIBLE_EVENT = "dashboard://visible";

/** `bool` payload — mirrors `EVT_SKY_VISIBLE` in `sky.rs`. */
export const SKY_VISIBLE_EVENT = "sky://visible";

/** `bool` payload — mirrors `EVT_SPACE_VISIBLE` in `space.rs`. */
export const SPACE_VISIBLE_EVENT = "space://visible";

type WakeListener = () => void;
type ChangeListener = (dormant: boolean) => void;

export type DormancyStore = {
  isDormant: () => boolean;
  set: (dormant: boolean) => void;
  /** Run `listener` every time dormancy ends. Returns the unsubscribe. */
  onWake: (listener: WakeListener) => () => void;
  /** Run `listener` on every change, going dormant and waking. Returns the unsubscribe. */
  subscribe: (listener: ChangeListener) => () => void;
};

/**
 * The state machine on its own, with its one side effect injected — so it can
 * be tested without a DOM or a Tauri runtime.
 */
export function createDormancyStore(
  onChange?: (dormant: boolean) => void,
): DormancyStore {
  let dormant = false;
  const wakeListeners = new Set<WakeListener>();
  const changeListeners = new Set<ChangeListener>();

  // Copy first: a listener may unsubscribe (or subscribe) while running. One
  // broken listener must not keep the others asleep.
  const run = <T,>(listeners: Set<T>, call: (listener: T) => void) => {
    for (const listener of [...listeners]) {
      try {
        call(listener);
      } catch (err) {
        console.error("[dormant] listener failed:", err);
      }
    }
  };

  return {
    isDormant: () => dormant,
    set(next) {
      if (next === dormant) return;
      dormant = next;
      onChange?.(next);
      run(changeListeners, (listener) => listener(next));
      if (!next) run(wakeListeners, (listener) => listener());
    },
    onWake(listener) {
      wakeListeners.add(listener);
      return () => {
        wakeListeners.delete(listener);
      };
    },
    subscribe(listener) {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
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
export const subscribeDormancy = store.subscribe;

let started = false;

/**
 * Start following this window's visibility: `DASHBOARD_VISIBLE_EVENT` in the
 * main window, `SKY_VISIBLE_EVENT` in Sky. Call once per window. Safe to call
 * again (it does nothing the second time).
 */
export function initDormancy(visibleEvent: string = DASHBOARD_VISIBLE_EVENT): void {
  if (started) return;
  started = true;

  const wake = () => store.set(false);

  void listen<boolean>(visibleEvent, (event) => {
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
