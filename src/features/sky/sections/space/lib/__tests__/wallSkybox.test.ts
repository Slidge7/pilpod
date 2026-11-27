import { describe, expect, it, vi } from "vitest";
import { SpaceCamera } from "../camera";
import { resolveSpaceDomeTarget, resolveSpaceWallNames, stepSpaceDomeName } from "../../hooks/useSpaceWallpapers";
import {
  SPACE_FLOOR_Y,
  computeSpaceRoomBounds,
  intersectSpaceCylinder,
  intersectSpaceWalls,
  mapWallUv,
  sampleSpaceDome,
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
    expect(resolveSpaceWallNames(true, names, null)).toEqual(["wp (1).jpg", "wp (2).jpg", "wp (3).jpg", "wp (4).jpg"]);
    // Wraps cleanly when fewer than 4 wallpapers exist.
    expect(resolveSpaceWallNames(true, ["a.jpg", "b.jpg"], "b.jpg")).toEqual(["b.jpg", "a.jpg", "b.jpg", "a.jpg"]);
    expect(resolveSpaceWallNames(false, names, "wp (1).jpg")).toBeNull();
    expect(resolveSpaceWallNames(true, [], null)).toBeNull();
  });
});

describe("Space 360° dome wallpaper selection", () => {
  const domes = ["01-night-city.jpg", "02-starry-cosmos.jpg", "03-sunset-ocean.jpg"];

  it("selects bundled or custom 360° environments and returns null when disabled or non-dome", () => {
    // Defaults to first bundled 360° panorama when stored selection is absent or missing.
    expect(resolveSpaceDomeTarget(true, "dome", domes, null, null, false)).toEqual({
      source: "bundled",
      key: "dome:bundled:01-night-city.jpg",
      value: "01-night-city.jpg",
      label: "Night city",
    });
    expect(resolveSpaceDomeTarget(true, "dome", domes, "missing.jpg", null, false)?.value).toBe("01-night-city.jpg");

    // Respects valid bundled selection.
    expect(resolveSpaceDomeTarget(true, "dome", domes, "02-starry-cosmos.jpg", null, false)).toEqual({
      source: "bundled",
      key: "dome:bundled:02-starry-cosmos.jpg",
      value: "02-starry-cosmos.jpg",
      label: "Starry cosmos",
    });

    // Uses custom disk image when active.
    expect(resolveSpaceDomeTarget(true, "dome", domes, "01-night-city.jpg", "C:\\Panos\\aurora_360.jpg", true)).toEqual(
      {
        source: "custom",
        key: "dome:custom:C:\\Panos\\aurora_360.jpg",
        value: "C:\\Panos\\aurora_360.jpg",
        label: "Aurora 360",
      },
    );

    // Returns null when disabled, in box/cylinder mode, or when no assets exist.
    expect(resolveSpaceDomeTarget(false, "dome", domes, "01-night-city.jpg", null, false)).toBeNull();
    expect(resolveSpaceDomeTarget(true, "box", domes, "01-night-city.jpg", null, false)).toBeNull();
    expect(resolveSpaceDomeTarget(true, "cylinder", domes, "01-night-city.jpg", null, false)).toBeNull();
    expect(resolveSpaceDomeTarget(true, "dome", [], null, null, false)).toBeNull();
  });

  it("steps cleanly forward and backward through bundled 360° panoramas with wraparound", () => {
    expect(stepSpaceDomeName(domes, "01-night-city.jpg", 1)).toBe("02-starry-cosmos.jpg");
    expect(stepSpaceDomeName(domes, "03-sunset-ocean.jpg", 1)).toBe("01-night-city.jpg");
    expect(stepSpaceDomeName(domes, "01-night-city.jpg", -1)).toBe("03-sunset-ocean.jpg");
    expect(stepSpaceDomeName(domes, null, 1)).toBe("01-night-city.jpg");
    expect(stepSpaceDomeName(domes, null, -1)).toBe("03-sunset-ocean.jpg");
    expect(stepSpaceDomeName([], null, 1)).toBeNull();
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
      const room = computeSpaceRoomBounds(worldBounds, pos, 4000, "box");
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

  it("keeps circular dome & cylinder floor perimeters enclosing all world corners and camera", () => {
    const corners = [
      { x: worldBounds.minX, z: worldBounds.minZ },
      { x: worldBounds.maxX, z: worldBounds.minZ },
      { x: worldBounds.maxX, z: worldBounds.maxZ },
      { x: worldBounds.minX, z: worldBounds.maxZ },
    ];
    for (const shape of ["dome", "cylinder"] as const) {
      for (const pos of [
        { x: 2320, y: 1200, z: 3000 },
        { x: 42000, y: 9000, z: -28000 },
      ]) {
        const room = computeSpaceRoomBounds(worldBounds, pos, 4000, shape);
        expect(room.shape).toBe(shape);
        expect(room.floorY).toBe(SPACE_FLOOR_Y);
        for (const corner of corners) {
          expect(Math.hypot(corner.x - room.cx, corner.z - room.cz)).toBeLessThan(room.radius);
        }
        expect(Math.hypot(pos.x - room.cx, pos.z - room.cz)).toBeLessThan(room.radius);
      }
    }
  });

  it("never paints the floor — rays hitting the floor before a wall return null (box)", () => {
    const camPos = { x: 2320, y: 1500, z: 1120 };
    const room = computeSpaceRoomBounds(worldBounds, camPos, 2400, "box");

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

  it("wraps 4 wallpapers seamlessly around 90° arcs on the 360° cylinder while leaving the floor untouched", () => {
    const camPos = { x: 2320, y: 1200, z: 1120 };
    const room = computeSpaceRoomBounds(worldBounds, camPos, 2400, "cylinder");

    // Floor exclusion invariant: downward rays hitting inside the circular floor return null.
    expect(intersectSpaceCylinder(camPos, { x: 0, y: -1, z: 0 }, room)).toBeNull();
    expect(intersectSpaceCylinder(camPos, { x: 0, y: -0.92, z: -0.39 }, room)).toBeNull();

    // Cardinal horizontal rays hit exact radius on North(0), East(1), South(2), West(3) at u = 0.5.
    const north = intersectSpaceCylinder(camPos, { x: 0, y: 0, z: -1 }, room)!;
    expect(north.face).toBe("north");
    expect(north.wallIndex).toBe(0);
    expect(north.u).toBeCloseTo(0.5, 4);
    expect(north.t).toBeCloseTo(room.radius, 2);

    const east = intersectSpaceCylinder(camPos, { x: 1, y: 0, z: 0 }, room)!;
    expect(east.face).toBe("east");
    expect(east.wallIndex).toBe(1);
    expect(east.u).toBeCloseTo(0.5, 4);

    const south = intersectSpaceCylinder(camPos, { x: 0, y: 0, z: 1 }, room)!;
    expect(south.face).toBe("south");
    expect(south.wallIndex).toBe(2);
    expect(south.u).toBeCloseTo(0.5, 4);

    const west = intersectSpaceCylinder(camPos, { x: -1, y: 0, z: 0 }, room)!;
    expect(west.face).toBe("west");
    expect(west.wallIndex).toBe(3);
    expect(west.u).toBeCloseTo(0.5, 4);

    // Moving right increases u left-to-right across the curved North wall.
    const leftHit = intersectSpaceCylinder(camPos, { x: -0.2, y: 0, z: -1 }, room)!;
    const rightHit = intersectSpaceCylinder(camPos, { x: 0.2, y: 0, z: -1 }, room)!;
    expect(rightHit.u).toBeGreaterThan(leftHit.u);
  });

  it("projects 360° equirectangular sky dome everywhere above the floor edge with zero top cutoff", () => {
    const camPos = { x: 2320, y: 1200, z: 1120 };
    const room = computeSpaceRoomBounds(worldBounds, camPos, 2400, "dome");

    // Floor exclusion invariant: any ray hitting the circular floor disc returns null (alpha = 0).
    expect(sampleSpaceDome(camPos, { x: 0, y: -1, z: 0 }, room)).toBeNull();
    expect(sampleSpaceDome(camPos, { x: 0, y: -0.85, z: -0.52 }, room)).toBeNull();
    expect(sampleSpaceDome(camPos, { x: 0.5, y: -0.85, z: 0.2 }, room)).toBeNull();

    // Downward ray that clears the circular floor perimeter DOES hit the surrounding 360° panorama.
    const pastRim = sampleSpaceDome(camPos, { x: 0, y: -0.1, z: -0.995 }, room);
    expect(pastRim).not.toBeNull();
    expect(pastRim!.v).toBeGreaterThan(0.5);

    // Horizon cardinal rays map cleanly around u in [0, 1) at v = 0.5.
    const north = sampleSpaceDome(camPos, { x: 0, y: 0, z: -1 }, room)!;
    expect(north.u).toBeCloseTo(0.5, 5);
    expect(north.v).toBeCloseTo(0.5, 5);

    const east = sampleSpaceDome(camPos, { x: 1, y: 0, z: 0 }, room)!;
    expect(east.u).toBeCloseTo(0.75, 5);
    expect(east.v).toBeCloseTo(0.5, 5);

    const west = sampleSpaceDome(camPos, { x: -1, y: 0, z: 0 }, room)!;
    expect(west.u).toBeCloseTo(0.25, 5);
    expect(west.v).toBeCloseTo(0.5, 5);

    // Straight-up zenith works with zero top cutoff and finite coordinates (even in Floor view looking up!).
    const zenith = sampleSpaceDome({ x: 2320, y: 18, z: 1120 }, { x: 0, y: 1, z: 0 }, room)!;
    expect(Number.isFinite(zenith.u)).toBe(true);
    expect(zenith.v).toBeCloseTo(0, 5);

    // Yaw rotation and horizon elevation offsets shift u and v predictably.
    const rotated = sampleSpaceDome(camPos, { x: 0, y: 0, z: -1 }, room, Math.PI / 2, 0)!;
    expect(rotated.u).toBeCloseTo(0.75, 5);
    const shiftedUp = sampleSpaceDome(camPos, { x: 0, y: 0, z: -1 }, room, 0, Math.PI / 6)!;
    expect(shiftedUp.v).toBeCloseTo(0.5 - 1 / 6, 5);

    // Moving right along SpaceCamera's right vector increases u left-to-right.
    const cam = new SpaceCamera();
    cam.current.yaw = 0;
    cam.current.pitch = -0.05;
    const { f, r } = cam.basis();
    const left = sampleSpaceDome(
      { x: 2320, y: 18, z: 1120 },
      { x: f.x - r.x * 0.2, y: 0.1, z: f.z - r.z * 0.2 },
      room,
    )!;
    const right = sampleSpaceDome(
      { x: 2320, y: 18, z: 1120 },
      { x: f.x + r.x * 0.2, y: 0.1, z: f.z + r.z * 0.2 },
      room,
    )!;
    expect(right.u).toBeGreaterThan(left.u);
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

describe("Space skybox WebGL context loss", () => {
  /** A WebGL context that records texture uploads and can be "lost". */
  function fakeGl() {
    const uploads: unknown[] = [];
    let id = 0;
    const gl: Record<string, unknown> = {
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      TEXTURE_2D: 5,
      createShader: () => ({ id: id++ }),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      createProgram: () => ({ id: id++ }),
      attachShader: () => {},
      linkProgram: () => {},
      deleteShader: () => {},
      getProgramParameter: () => true,
      createBuffer: () => ({ id: id++ }),
      bindBuffer: () => {},
      bufferData: () => {},
      getAttribLocation: () => 0,
      useProgram: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      getExtension: () => null,
      createTexture: () => ({ id: id++ }),
      bindTexture: () => {},
      texImage2D: (...args: unknown[]) => uploads.push(args[args.length - 1]),
      texParameteri: () => {},
      pixelStorei: () => {},
      generateMipmap: () => {},
      getUniformLocation: () => ({}),
      uniform1i: () => {},
      clearColor: () => {},
      viewport: () => {},
      clear: () => {},
      uniform2f: () => {},
      uniform1f: () => {},
      uniform3f: () => {},
      uniform4f: () => {},
      activeTexture: () => {},
      drawArrays: vi.fn(),
      TRIANGLE_STRIP: 5,
      TEXTURE0: 0,
      TEXTURE1: 1,
      TEXTURE2: 2,
      TEXTURE3: 3,
      TEXTURE4: 4,
      deleteTexture: () => {},
      deleteBuffer: () => {},
      deleteProgram: () => {},
      drawingBufferWidth: 100,
      drawingBufferHeight: 100,
    };
    return { gl, uploads };
  }

  function fakeCanvas(gl: unknown) {
    const listeners = new Map<string, (event: Event) => void>();
    const classes = new Set<string>();
    return {
      canvas: {
        getContext: () => gl,
        addEventListener: (type: string, fn: (event: Event) => void) => listeners.set(type, fn),
        removeEventListener: (type: string) => listeners.delete(type),
        classList: {
          toggle: (name: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(name)) classes.delete(name);
              else classes.add(name);
            } else if (force) {
              classes.add(name);
            } else {
              classes.delete(name);
            }
          },
          contains: (name: string) => classes.has(name),
        },
      } as unknown as HTMLCanvasElement,
      fire: (type: string) => {
        const event = { preventDefault: vi.fn() } as unknown as Event;
        listeners.get(type)?.(event);
        return event;
      },
      listeners,
      classes,
    };
  }

  it("stops drawing when lost, hides the lost placeholder, and uploads the dome again when restored", async () => {
    const { SpaceWallSkybox } = await import("../wallSkybox");
    const { gl, uploads } = fakeGl();
    const { canvas, fire, listeners, classes } = fakeCanvas(gl);
    const restored = vi.fn();
    const skybox = new SpaceWallSkybox(canvas, restored);
    const dome = { key: "dome:a", canvas: { tag: "dome image" } as unknown as HTMLCanvasElement, aspect: 2 };
    skybox.setConfig({ enabled: true, shape: "dome", fit: "center", walls: null, dome });
    expect(skybox.hasWalls).toBe(true);
    expect(classes.has("is-lost")).toBe(false);
    expect(uploads).toContain(dome.canvas);

    const lost = fire("webglcontextlost");
    expect(lost.preventDefault).toHaveBeenCalled();
    expect(skybox.hasWalls).toBe(false);
    expect(classes.has("is-lost")).toBe(true);

    uploads.length = 0;
    fire("webglcontextrestored");
    expect(skybox.hasWalls).toBe(true);
    expect(classes.has("is-lost")).toBe(false);
    expect(uploads).toContain(dome.canvas);
    expect(restored).toHaveBeenCalledOnce();

    // Dispose frees GPU resources without calling loseContext(), which would permanently
    // brick the <canvas> on re-attach (e.g. React.StrictMode double-mount or SPA remount).
    const loseContext = vi.fn();
    (gl as Record<string, unknown>).getExtension = (name: string) =>
      name === "WEBGL_lose_context" ? { loseContext } : null;

    skybox.dispose();
    expect(listeners.size).toBe(0);
    expect(loseContext).not.toHaveBeenCalled();
  });

  it("skips gl.drawArrays on unchanged pulse-only frames and redraws on camera, theme, resize or config change", async () => {
    const { SpaceWallSkybox } = await import("../wallSkybox");
    const { gl } = fakeGl();
    const { canvas, fire } = fakeCanvas(gl);
    const skybox = new SpaceWallSkybox(canvas);
    const dome = { key: "dome:a", canvas: { tag: "dome image" } as unknown as HTMLCanvasElement, aspect: 2 };
    const cfg = { enabled: true, shape: "dome" as const, fit: "center" as const, walls: null, dome };
    skybox.setConfig(cfg);

    const cam = new SpaceCamera();
    cam.resize(1200, 800);
    const bounds = { minX: -200, maxX: 2000, minZ: -200, maxZ: 1200 };
    const drawArrays = gl.drawArrays as ReturnType<typeof vi.fn>;

    // First draw executes WebGL drawArrays.
    const room1 = skybox.render(cam, bounds, true, "#8b5cf6");
    expect(room1).not.toBeNull();
    expect(drawArrays).toHaveBeenCalledTimes(1);

    // Identical pulse-only frame skips WebGL drawArrays and returns cached room bounds.
    const room2 = skybox.render(cam, bounds, true, "#8b5cf6");
    expect(room2).toEqual(room1);
    expect(drawArrays).toHaveBeenCalledTimes(1);

    // Camera move redraws.
    cam.current.yaw += 0.1;
    skybox.render(cam, bounds, true, "#8b5cf6");
    expect(drawArrays).toHaveBeenCalledTimes(2);

    // Theme change redraws.
    skybox.render(cam, bounds, false, "#8b5cf6");
    expect(drawArrays).toHaveBeenCalledTimes(3);

    // Canvas backing-store resize redraws.
    gl.drawingBufferWidth = 200;
    skybox.render(cam, bounds, false, "#8b5cf6");
    expect(drawArrays).toHaveBeenCalledTimes(4);

    // Explicit invalidate / setConfig / context restore each trigger a redraw.
    skybox.invalidate();
    skybox.render(cam, bounds, false, "#8b5cf6");
    expect(drawArrays).toHaveBeenCalledTimes(5);

    skybox.setConfig(cfg);
    skybox.render(cam, bounds, false, "#8b5cf6");
    expect(drawArrays).toHaveBeenCalledTimes(6);

    fire("webglcontextlost");
    fire("webglcontextrestored");
    skybox.render(cam, bounds, false, "#8b5cf6");
    expect(drawArrays).toHaveBeenCalledTimes(7);

    skybox.dispose();
  });
});
