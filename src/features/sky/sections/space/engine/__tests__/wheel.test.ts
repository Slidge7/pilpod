import { describe, expect, it } from "vitest";
import { DEFAULT_TARGET_Y, MIN_CAMERA_Y, MIN_DISTANCE, SpaceCamera } from "../../lib/camera";
import { arrowAngle, navigateWheel, wheelFeedback, type SpaceWheelInput } from "../input/wheel";

const wheel = (changes: Partial<SpaceWheelInput> = {}): SpaceWheelInput => ({
  deltaX: 0,
  deltaY: 100,
  deltaMode: 0,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...changes,
});

function camera() {
  const cam = new SpaceCamera();
  cam.resize(1200, 800);
  return cam;
}

describe("Space navigation", () => {
  it("moves smoothly in and out through 3D space along the cursor ray on vertical wheel scrolling", () => {
    const cam = camera();
    const beforePos = cam.positionFor(cam.goal);
    const hovered = cam.ground(860, 320, DEFAULT_TARGET_Y, cam.goal)!;

    const inAction = navigateWheel(cam, wheel({ deltaY: -110 }), 860, 320);
    expect(inAction).toBe("move-in");
    const afterPos = cam.positionFor(cam.goal);
    expect(Math.hypot(afterPos.x - hovered.x, afterPos.y - hovered.y, afterPos.z - hovered.z)).toBeLessThan(
      Math.hypot(beforePos.x - hovered.x, beforePos.y - hovered.y, beforePos.z - hovered.z),
    );

    // Moving strictly along the cursor ray keeps the hovered point aligned under the cursor.
    const projectedAfter = cam.project(hovered, cam.goal);
    expect(projectedAfter.x).toBeCloseTo(860, 0);
    expect(projectedAfter.y).toBeCloseTo(320, 0);

    // Continuous forward scrolling flies smoothly past MIN_DISTANCE instead of stalling like zoom.
    cam.goal.distance = MIN_DISTANCE;
    const posAtClose = cam.positionFor(cam.goal);
    expect(navigateWheel(cam, wheel({ deltaY: -110 }), 600, 400)).toBe("move-in");
    const posAfterFly = cam.positionFor(cam.goal);
    expect(Math.hypot(posAfterFly.x - posAtClose.x, posAfterFly.z - posAtClose.z)).toBeGreaterThan(50);

    // Scrolling back out returns "move-out" and pulls the camera backward.
    const distBeforeOut = cam.goal.distance;
    expect(navigateWheel(cam, wheel({ deltaY: 110 }), 600, 400)).toBe("move-out");
    expect(cam.goal.distance).toBeGreaterThan(distBeforeOut);
  });

  it("glides sideways on strongly horizontal trackpad scrolling", () => {
    const cam = camera();
    const beforeX = cam.goal.x;
    const beforeDist = cam.goal.distance;
    navigateWheel(cam, wheel({ deltaX: 80, deltaY: 0 }), 600, 400);
    expect(cam.goal.x).not.toBe(beforeX);
    expect(cam.goal.distance).toBe(beforeDist);
  });

  it("uses Shift and two-axis scrolling for tilt and rotation", () => {
    const cam = camera();
    const before = { ...cam.goal };
    navigateWheel(cam, wheel({ shiftKey: true, deltaX: 80, deltaY: 60 }), 600, 400);
    expect(cam.goal.yaw).toBeLessThan(before.yaw);
    expect(cam.goal.pitch).toBeGreaterThan(before.pitch);
    expect(cam.goal.distance).toBe(before.distance);
  });

  it("zooms smoothly on Ctrl or Command pinch scrolling and normalizes line scrolling", () => {
    const a = camera();
    const b = camera();
    navigateWheel(a, wheel({ ctrlKey: true, deltaY: -2 }), 600, 400);
    navigateWheel(b, wheel({ ctrlKey: true, deltaY: -100 }), 600, 400);
    expect(a.goal.distance).toBeGreaterThan(b.goal.distance);

    const c = camera();
    const d = camera();
    navigateWheel(c, wheel({ deltaY: 3, deltaMode: 1 }), 600, 400);
    navigateWheel(d, wheel({ deltaY: 48 }), 600, 400);
    expect(c.goal.distance).toBeCloseTo(d.goal.distance, 3);
  });

  it("retains rotation and tilt modifier shortcuts and preserves aerial orbit on Alt tilt", () => {
    const cam = camera();
    const before = { ...cam.goal };
    navigateWheel(cam, wheel({ ctrlKey: true, shiftKey: true }), 600, 400);
    expect(cam.goal.yaw).not.toBe(before.yaw);
    expect(cam.goal.pitch).toBe(before.pitch);

    cam.startAerialOrbit({ minX: 0, minZ: 0, maxX: 1200, maxZ: 1200 }, { instant: true });
    const pitchBefore = cam.goal.pitch;
    navigateWheel(cam, wheel({ altKey: true, deltaY: 80 }), 600, 400);
    expect(cam.goal.pitch).toBeGreaterThan(pitchBefore);
    expect(cam.orbitActive).toBe(true);
  });

  it("cannot travel below the floor or produce non-finite coordinates", () => {
    const cam = camera();
    cam.orbit(0, -9000);
    for (let i = 0; i < 200; i++) cam.moveAt(600, 400, 3);
    expect(cam.positionFor(cam.goal).y).toBeGreaterThanOrEqual(MIN_CAMERA_Y - 1e-8);
    expect(Object.values(cam.goal).every(Number.isFinite)).toBe(true);
  });

  it("tells the gesture orb what happened", () => {
    const still = { yawBefore: 1, yawAfter: 1, pitchBefore: 0.5, pitchAfter: 0.5 };
    expect(wheelFeedback("move-in", still, wheel())).toEqual({ kind: "move-in", flashPivot: false });
    expect(wheelFeedback("rotate", { ...still, yawAfter: 0.8 }, wheel())).toEqual({
      kind: "rotate",
      dir: 1,
      flashPivot: true,
    });
    expect(wheelFeedback("rotate", { ...still, yawAfter: 1.2 }, wheel())).toMatchObject({ dir: -1 });
    expect(wheelFeedback("tilt", { ...still, pitchAfter: 0.4 }, wheel())).toMatchObject({ kind: "tilt", dir: -1 });
    expect(wheelFeedback("pan", still, wheel({ deltaX: 80, deltaY: 0 }))).toEqual({
      kind: "pan",
      angle: arrowAngle(-80, 0),
      flashPivot: false,
    });
    expect(wheelFeedback(null, still, wheel())).toBeNull();
  });
});
