import { clamp, SpaceCamera } from "../../lib/camera";

export type SpaceWheelInput = {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

export type SpaceWheelAction = "move-in" | "move-out" | "pan" | "rotate" | "tilt" | null;

/**
 * Game & map-native wheel navigation:
 * - Plain vertical scroll (and Ctrl/Cmd pinch) moves the camera in / out through
 *   3D space along the cursor ray (or adjusts distance while aerial-orbiting).
 * - Pure horizontal scroll glides sideways across tabs.
 * - Shift + scroll orbits yaw & pitch; Alt + scroll tilts pitch (down to floor level).
 */
export function navigateWheel(camera: SpaceCamera, event: SpaceWheelInput, x: number, y: number): SpaceWheelAction {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
  const dx = clamp(event.deltaX * unit, -400, 400);
  const dy = clamp(event.deltaY * unit, -400, 400);
  const control = event.ctrlKey || event.metaKey;

  if (control && event.shiftKey) {
    camera.orbit((Math.abs(dx) > Math.abs(dy) ? dx : dy) * 0.4, 0);
    return "rotate";
  }
  if (event.shiftKey) {
    camera.orbit(dx * 0.4, dy * 0.4);
    return Math.abs(dy) > Math.abs(dx) ? "tilt" : "rotate";
  }
  if (event.altKey) {
    camera.orbit(0, (dy || dx) * 0.4, camera.orbitActive);
    return "tilt";
  }
  if (control) {
    const amount = dy || dx;
    // Fine trackpad pinch sends small deltas (~1..15); mouse Ctrl+wheel sends ~100..120.
    const notches = clamp(Math.abs(amount) < 40 ? -amount * 0.045 : -amount / 100, -3, 3);
    if (camera.moveAt(x, y, notches)) {
      return notches > 0 ? "move-in" : "move-out";
    }
    return null;
  }
  if (Math.abs(dx) > Math.abs(dy) * 1.5 && Math.abs(dx) > 1) {
    camera.pan(-dx * 1.15, 0);
    return "pan";
  }
  if (dy !== 0) {
    const notches = clamp(Math.abs(dy) < 40 ? -dy * 0.032 : -dy / 110, -2.5, 2.5);
    if (camera.moveAt(x, y, notches)) {
      return notches > 0 ? "move-in" : "move-out";
    }
  }
  return null;
}

export type WheelFeedback =
  | { kind: "move-in" | "move-out"; flashPivot: false }
  | { kind: "rotate" | "tilt"; dir: number; flashPivot: true }
  | { kind: "pan"; angle: number; flashPivot: false };

/** Screen angle of a pan arrow pointing along (vx, vy), 0 = up. */
export const arrowAngle = (vx: number, vy: number) => Math.atan2(vx, -vy);

/**
 * What the floating gesture orb shows for a wheel action, given the camera before and
 * after. Rotate and tilt also flash the pivot marker.
 */
export function wheelFeedback(
  action: SpaceWheelAction,
  change: { yawBefore: number; yawAfter: number; pitchBefore: number; pitchAfter: number },
  event: Pick<SpaceWheelInput, "deltaX" | "deltaY">,
): WheelFeedback | null {
  switch (action) {
    case "move-in":
    case "move-out":
      return { kind: action, flashPivot: false };
    case "rotate":
      return { kind: "rotate", dir: Math.sign(change.yawBefore - change.yawAfter) || 1, flashPivot: true };
    case "tilt":
      return { kind: "tilt", dir: Math.sign(change.pitchAfter - change.pitchBefore) || 1, flashPivot: true };
    case "pan":
      return { kind: "pan", angle: arrowAngle(-event.deltaX, -event.deltaY), flashPivot: false };
    default:
      return null;
  }
}
