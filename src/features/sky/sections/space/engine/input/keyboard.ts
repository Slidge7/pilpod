import { DEFAULT_TARGET_Y, type SpaceCamera } from "../../lib/camera";

/**
 * Keyboard input on the Space stage: which key means what (`routeStageKey`), and
 * how held flight keys move the camera each frame (`applyFlight`).
 *
 * Escape's "step back" and the "/" search shortcut are window-wide and live with
 * the selection (lib/escape.ts); on the stage Escape only cancels the gesture.
 */

export type StageKeyEvent = {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  /** The stage element itself has focus (not a card button inside it). */
  onStage: boolean;
  /** Focus is in an input, select, textarea or contenteditable. */
  inField: boolean;
  /** Focus is on a button. */
  onButton: boolean;
};

export type StageKeyCommand =
  | { type: "step"; dir: 1 | -1 }
  | { type: "toggleOrbit" }
  | { type: "hotkey"; index: number }
  | { type: "resetAll" }
  | { type: "cancelGesture" }
  | { type: "fly"; key: string }
  | { type: "zoom"; notches: number };

/** Keys held for flight. Lower-case, as `KeyboardEvent.key.toLowerCase()`. */
export const FLY_KEYS = new Set([
  "w",
  "a",
  "s",
  "d",
  "q",
  "e",
  "r",
  "f",
  "shift",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
]);

/** Notches for + / − (the camera pod buttons use 1.35). */
export const KEY_ZOOM_NOTCHES = 1.2;

/**
 * What a key press on the stage does, or null to leave it alone. Every command
 * except `cancelGesture` should `preventDefault`; `step` only when a card was there
 * to step to, so Tab can still move focus.
 */
export function routeStageKey(event: StageKeyEvent): StageKeyCommand | null {
  if (event.inField) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const key = event.key.toLowerCase();

  if (key === "tab") return event.onStage ? { type: "step", dir: event.shiftKey ? -1 : 1 } : null;
  if (key === "escape") return { type: "cancelGesture" };
  if (key === "+" || key === "=") return { type: "zoom", notches: KEY_ZOOM_NOTCHES };
  if (key === "-") return { type: "zoom", notches: -KEY_ZOOM_NOTCHES };
  // The rest belong to a focused button when there is one (Space presses it).
  if (event.onButton) return null;
  if (key === " ") return { type: "toggleOrbit" };
  if (/^[1-9]$/.test(key)) return { type: "hotkey", index: Number(key) - 1 };
  if (key === "0" || key === "home") return { type: "resetAll" };
  if (FLY_KEYS.has(key)) return { type: "fly", key };
  return null;
}

/** Turn rate (rad/s) for Q / E, tilt rate for R / F, Shift speed-up. */
export const FLY_TURN_RATE = 1.45;
export const FLY_TILT_RATE = 1.05;
export const FLY_BOOST = 2.1;

/**
 * Advance the camera for one frame of held flight keys: W/S/↑/↓ forward and back,
 * A/D/←/→ sideways, Q/E turn, R/F tilt, Shift boosts. Moving or turning stops
 * circling. Returns whether any flight key acted.
 */
export function applyFlight(cam: SpaceCamera, keys: ReadonlySet<string>, dt: number): boolean {
  if (!keys.size) return false;
  const held = (...names: string[]) => names.some((name) => keys.has(name));
  const boost = held("shift") ? FLY_BOOST : 1;
  const step = Math.max(420, cam.goal.distance * 0.62) * dt * boost;
  const forward = (held("w", "arrowup") ? 1 : 0) - (held("s", "arrowdown") ? 1 : 0);
  const right = (held("d", "arrowright") ? 1 : 0) - (held("a", "arrowleft") ? 1 : 0);
  const turn = (held("e") ? 1 : 0) - (held("q") ? 1 : 0);
  const tilt = (held("r") ? 1 : 0) - (held("f") ? 1 : 0);

  if (forward || right) {
    cam.stopOrbit();
    cam.vx = 0;
    cam.vz = 0;
    const yaw = cam.goal.yaw;
    cam.goal.x += (-Math.sin(yaw) * forward + Math.cos(yaw) * right) * step;
    cam.goal.z += (-Math.cos(yaw) * forward - Math.sin(yaw) * right) * step;
    cam.goal.y = DEFAULT_TARGET_Y;
  }
  if (turn) {
    cam.stopOrbit();
    cam.goal.yaw += turn * FLY_TURN_RATE * dt;
  }
  if (tilt) cam.setPitch(cam.goal.pitch + tilt * FLY_TILT_RATE * dt);
  return Boolean(forward || right || turn || tilt);
}
