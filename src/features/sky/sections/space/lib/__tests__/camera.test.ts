import { describe, expect, it } from "vitest";
import {
  AERIAL_VIEW_PRESETS,
  DEFAULT_TARGET_Y,
  MIN_CAMERA_Y,
  MIN_DISTANCE,
  MIN_PITCH,
  SpaceCamera,
} from "../camera";
import { FULL_CARD_MIN_SCALE } from "../renderer";

describe("Space camera", () => {
  it("projects the camera target in the middle of the viewport", () => {
    const camera = new SpaceCamera();
    camera.resize(1200, 800);
    const c = camera.current;
    const point = camera.project({ x: c.x, y: c.y, z: c.z });
    expect(point.visible).toBe(true);
    expect(point.x).toBeCloseTo(600);
    expect(point.y).toBeCloseTo(400);
  });

  it("round-trips screen points on the ground for dragging", () => {
    const camera = new SpaceCamera();
    camera.resize(1200, 800);
    for (const [x, y] of [
      [400, 350],
      [600, 500],
      [900, 650],
    ]) {
      const point = camera.ground(x, y, 190)!;
      expect(point).not.toBeNull();
      const projected = camera.project(point);
      expect(projected.x).toBeCloseTo(x);
      expect(projected.y).toBeCloseTo(y);
    }
  });

  it("frames a whole town and bounds zoom and pitch", () => {
    const camera = new SpaceCamera();
    camera.resize(1000, 700);
    camera.frame({ minX: 0, minZ: 0, maxX: 2200, maxZ: 1600 }, true);
    for (const x of [0, 2200]) {
      for (const z of [0, 1600]) {
        const p = camera.project({ x, y: 190, z });
        expect(p.visible).toBe(true);
        expect(p.x).toBeGreaterThan(0);
        expect(p.x).toBeLessThan(1000);
        expect(p.y).toBeGreaterThan(0);
        expect(p.y).toBeLessThan(700);
      }
    }
    for (let i = 0; i < 100; i++) camera.zoom(-9999);
    expect(camera.goal.distance).toBe(MIN_DISTANCE);
    camera.orbit(0, -9000);
    expect(camera.goal.pitch).toBe(MIN_PITCH);
    expect(camera.position.y).toBeGreaterThan(0);
  });

  it("pans strictly across the horizontal ground plane without drifting altitude", () => {
    const camera = new SpaceCamera();
    camera.resize(1200, 800);
    const grabbed = camera.ground(500, 420, DEFAULT_TARGET_Y)!;
    camera.panGround(500, 420, 680, 320, DEFAULT_TARGET_Y);
    camera.current = { ...camera.goal };
    const after = camera.project(grabbed);
    expect(after.x).toBeCloseTo(680, 0);
    expect(after.y).toBeCloseTo(320, 0);
    expect(camera.goal.y).toBe(DEFAULT_TARGET_Y);
  });

  it("starts continuous aerial orbit around a selected browser town and supports zooming while circling", () => {
    const camera = new SpaceCamera();
    camera.resize(1200, 800);
    const bounds = { minX: 1000, minZ: 500, maxX: 2600, maxZ: 1900 };
    camera.startAerialOrbit(bounds, { instant: true });
    expect(camera.orbitActive).toBe(true);
    expect(camera.goal.x).toBeCloseTo(1800);
    expect(camera.goal.z).toBeCloseTo(1200);

    const startYaw = camera.goal.yaw;
    const stillMoving = camera.step(0.05);
    expect(stillMoving).toBe(true);
    expect(camera.goal.yaw).toBeGreaterThan(startYaw);

    // Zooming in while orbiting keeps circling while bringing cards closer.
    const distBefore = camera.goal.distance;
    camera.zoomAt(600, 400, 0.7);
    expect(camera.orbitActive).toBe(true);
    expect(camera.goal.distance).toBeLessThan(distBefore);

    // Panning exits auto-orbit cleanly so the camera never fights the user.
    camera.pan(25, 0);
    expect(camera.orbitActive).toBe(false);
  });

  it("clips partly visible polygons into finite screen coordinates", () => {
    const camera = new SpaceCamera();
    camera.resize(1000, 700);
    const polygon = camera.polygon([
      { x: -10000, y: 0, z: -10000 },
      { x: 10000, y: 0, z: -10000 },
      { x: 10000, y: 0, z: 10000 },
      { x: -10000, y: 0, z: 10000 },
    ]);
    expect(polygon.length).toBeGreaterThan(2);
    expect(polygon.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it("eases camera movement and becomes idle once the view settles", () => {
    const camera = new SpaceCamera();
    camera.pan(50, 20);
    const old = camera.current.x;
    expect(camera.step(1 / 60)).toBe(true);
    expect(camera.current.x).not.toBe(old);
    expect(camera.current.x).not.toBe(camera.goal.x);
    for (let i = 0; i < 240; i++) camera.step(1 / 60);
    expect(camera.step(1 / 60)).toBe(false);
  });

  it("round-trips screen points with unproject for 3D card height dragging", () => {
    const camera = new SpaceCamera();
    camera.resize(1200, 800);
    const point = { x: 240, y: 420, z: -180 };
    const projected = camera.project(point);
    expect(projected.visible).toBe(true);
    const restored = camera.unproject(projected.x, projected.y, projected.depth);
    expect(restored.x).toBeCloseTo(point.x, 3);
    expect(restored.y).toBeCloseTo(point.y, 3);
    expect(restored.z).toBeCloseTo(point.z, 3);
  });

  it("keeps live DOM cards displayed even when zoomed far out", () => {
    expect(FULL_CARD_MIN_SCALE).toBeLessThanOrEqual(0.1);
  });

  it("tilts all the way down to floor level while staying cleanly above the floor", () => {
    const camera = new SpaceCamera();
    camera.resize(1200, 800);
    camera.orbit(0, -9000);
    expect(camera.goal.pitch).toBe(MIN_PITCH);
    expect(MIN_PITCH).toBeLessThanOrEqual(0);
    expect(camera.positionFor(camera.goal).y).toBeGreaterThanOrEqual(MIN_CAMERA_Y - 1e-6);
    expect(camera.positionFor(camera.goal).y).toBeLessThan(120);
  });

  it("applies aerial view presets (floor, low, high, close, wide) with circling and reverse controls", () => {
    const camera = new SpaceCamera();
    camera.resize(1200, 800);
    const bounds = { minX: 400, minZ: 200, maxX: 2000, maxZ: 1400 };
    const low = AERIAL_VIEW_PRESETS.find((p) => p.id === "low")!;
    const close = AERIAL_VIEW_PRESETS.find((p) => p.id === "close")!;
    const high = AERIAL_VIEW_PRESETS.find((p) => p.id === "high")!;

    camera.startAerialOrbit(bounds, { instant: true, pitch: low.pitch, zoom: low.zoom, speed: -0.32, circling: true });
    expect(camera.orbitActive).toBe(true);
    expect(camera.goal.pitch).toBeCloseTo(low.pitch);
    const yawBefore = camera.goal.yaw;
    camera.step(0.05);
    expect(camera.goal.yaw).toBeLessThan(yawBefore);

    const lowDist = camera.goal.distance;
    camera.applyAerialView(bounds, { pitch: close.pitch, zoom: close.zoom, circling: false });
    expect(camera.orbitActive).toBe(false);
    expect(camera.goal.distance).toBeLessThan(lowDist);

    camera.applyAerialView(bounds, { pitch: high.pitch, zoom: high.zoom, circling: true });
    expect(camera.orbitActive).toBe(true);
    expect(camera.goal.pitch).toBeCloseTo(high.pitch);
  });
});
