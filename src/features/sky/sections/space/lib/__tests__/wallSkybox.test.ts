import { describe, expect, it } from "vitest";
import { SpaceCamera } from "../camera";
import { resolveSpaceWallNames } from "../../hooks/useSpaceWallpapers";
import {
  SPACE_FLOOR_Y,
  computeSpaceRoomBounds,
  intersectSpaceWalls,
  mapWallUv,
} from "../wallSkybox";

describe("Space 4-wall wallpaper assignment", () => {
  it("assigns Wall 0 to the main view wallpaper and Walls 1..3 to index +1, +2, +3 with wraparound", () => {
    const names = ["wp (1).jpg", "wp (2).jpg", "wp (3).jpg", "wp (4).jpg", "wp (5).jpg", "wp (6).jpg"];
    expect(resolveSpaceWallNames(true, names, "wp (4).jpg")).toEqual([
      "wp (4).jpg",
      "wp (5).jpg",
      "wp (6).jpg",
      "wp (1).jpg",
    ]);
    // Falls back to indices 0, 1, 2, 3 when main view wallpaper is off.
    expect(resolveSpaceWallNames(true, names, null)).toEqual([
      "wp (1).jpg",
      "wp (2).jpg",
      "wp (3).jpg",
      "wp (4).jpg",
    ]);
    // Wraps cleanly when fewer than 4 wallpapers exist.
    expect(resolveSpaceWallNames(true, ["a.jpg", "b.jpg"], "b.jpg")).toEqual([
      "b.jpg",
      "a.jpg",
      "b.jpg",
      "a.jpg",
    ]);
    expect(resolveSpaceWallNames(false, names, "wp (1).jpg")).toBeNull();
    expect(resolveSpaceWallNames(true, [], null)).toBeNull();
  });
});

describe("Space 3D walls above floor edge", () => {
  const worldBounds = { minX: -160, maxX: 4800, minZ: -160, maxZ: 2400 };

  it("keeps the 4 walls enclosing both world bounds and camera at extreme distances", () => {
    for (const pos of [
      { x: 2320, y: 1200, z: 3000 },
      { x: 50000, y: 12000, z: -40000 },
      { x: -30000, y: 800, z: 25000 },
    ]) {
      const room = computeSpaceRoomBounds(worldBounds, pos, 4000);
      expect(room.floorY).toBe(SPACE_FLOOR_Y);
      expect(room.minX).toBeLessThan(worldBounds.minX);
      expect(room.maxX).toBeGreaterThan(worldBounds.maxX);
      expect(room.minZ).toBeLessThan(worldBounds.minZ);
      expect(room.maxZ).toBeGreaterThan(worldBounds.maxZ);
      expect(pos.x).toBeGreaterThan(room.minX);
      expect(pos.x).toBeLessThan(room.maxX);
      expect(pos.z).toBeGreaterThan(room.minZ);
      expect(pos.z).toBeLessThan(room.maxZ);
    }
  });

  it("never paints the floor — rays hitting the floor before a wall return null", () => {
    const camPos = { x: 2320, y: 1500, z: 1120 };
    const room = computeSpaceRoomBounds(worldBounds, camPos, 2400);

    // Straight down hits the floor.
    expect(intersectSpaceWalls(camPos, { x: 0, y: -1, z: 0 }, room)).toBeNull();
    // Steeply down toward North still hits the floor well before North wall.
    expect(intersectSpaceWalls(camPos, { x: 0, y: -0.9, z: -0.43 }, room)).toBeNull();

    // Horizontal rays hit each of the 4 walls strictly above SPACE_FLOOR_Y.
    const north = intersectSpaceWalls(camPos, { x: 0, y: 0, z: -1 }, room)!;
    expect(north.face).toBe("north");
    expect(north.wallIndex).toBe(0);
    expect(north.point.y).toBeGreaterThan(SPACE_FLOOR_Y);

    const east = intersectSpaceWalls(camPos, { x: 1, y: 0, z: 0 }, room)!;
    expect(east.face).toBe("east");
    expect(east.wallIndex).toBe(1);

    const south = intersectSpaceWalls(camPos, { x: 0, y: 0, z: 1 }, room)!;
    expect(south.face).toBe("south");
    expect(south.wallIndex).toBe(2);

    const west = intersectSpaceWalls(camPos, { x: -1, y: 0, z: 0 }, room)!;
    expect(west.face).toBe("west");
    expect(west.wallIndex).toBe(3);

    // Moving right along SpaceCamera's right vector increases u left-to-right on North wall.
    const cam = new SpaceCamera();
    cam.current.yaw = 0;
    cam.current.pitch = 0.22;
    const { f, r } = cam.basis();
    const leftHit = intersectSpaceWalls(camPos, { x: f.x - r.x * 0.2, y: 0, z: f.z - r.z * 0.2 }, room)!;
    const rightHit = intersectSpaceWalls(camPos, { x: f.x + r.x * 0.2, y: 0, z: f.z + r.z * 0.2 }, room)!;
    expect(rightHit.u).toBeGreaterThan(leftHit.u);
  });

  it("maps wall UVs accurately for bottom, center, top, repeat, mirror, fit, and stretch options", () => {
    const wallAspect = 2.0;
    const portrait = 0.5; // 1:2 portrait image on a 2:1 wide wall

    // Bottom: floor edge (vRaw = 1) anchors exactly to bottom of image (v = 1).
    expect(mapWallUv(0.5, 1, wallAspect, portrait, "bottom")).toEqual({ u: 0.5, v: 1, visible: true });
    expect(mapWallUv(0.5, 0, wallAspect, portrait, "bottom").v).toBeCloseTo(0.75);

    // Center: middle of wall maps to middle of image (v = 0.5).
    expect(mapWallUv(0.5, 0.5, wallAspect, portrait, "center")).toEqual({ u: 0.5, v: 0.5, visible: true });

    // Top: top of wall (vRaw = 0) anchors to top of image (v = 0).
    expect(mapWallUv(0.5, 0, wallAspect, portrait, "top")).toEqual({ u: 0.5, v: 0, visible: true });
    expect(mapWallUv(0.5, 1, wallAspect, portrait, "top").v).toBeCloseTo(0.25);

    // Repeat: tiles 4 times horizontally (2.0 / 0.5) while keeping full image height.
    expect(mapWallUv(0.125, 0.8, wallAspect, portrait, "repeat")).toEqual({ u: 0.5, v: 0.8, visible: true });
    expect(mapWallUv(0.375, 0.8, wallAspect, portrait, "repeat")).toEqual({ u: 0.5, v: 0.8, visible: true });

    // Mirror: second tile reverses direction seamlessly at tile boundary.
    expect(mapWallUv(0.25, 0.5, wallAspect, portrait, "mirror").u).toBeCloseTo(1);
    expect(mapWallUv(0.375, 0.5, wallAspect, portrait, "mirror").u).toBeCloseTo(0.5);

    // Fit: hides side margins outside the uncropped image width while keeping center visible.
    expect(mapWallUv(0.5, 0.5, wallAspect, portrait, "fit")).toEqual({ u: 0.5, v: 0.5, visible: true });
    expect(mapWallUv(0.05, 0.5, wallAspect, portrait, "fit").visible).toBe(false);

    // Stretch: maps 1:1 across the full wall.
    expect(mapWallUv(0.25, 0.75, wallAspect, portrait, "stretch")).toEqual({ u: 0.25, v: 0.75, visible: true });
  });
});
