import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

// The engine run below needs walls without WebGL: a skybox that "draws" a room of the
// chosen shape and returns its bounds like the real one.
const fakeWalls = vi.hoisted(() => ({ shape: "box" as "box" | "cylinder" | "dome", on: true }));
vi.mock("../../lib/wallSkybox", async (importActual) => {
  const actual = await importActual<typeof import("../../lib/wallSkybox")>();
  class FakeSkybox {
    get hasWalls() {
      return fakeWalls.on;
    }
    setConfig() {}
    clear() {}
    dispose() {}
    render(cam: import("../../lib/camera").SpaceCamera, bounds: import("../../lib/layout").Bounds) {
      return actual.computeSpaceRoomBounds(bounds, cam.position, cam.current.distance, fakeWalls.shape);
    }
  }
  return { ...actual, SpaceWallSkybox: FakeSkybox };
});

import { SpaceCamera, type Projection } from "../../lib/camera";
import { computeSpaceRoomBounds, type SpaceRoomBounds, type SpaceWallFace } from "../../lib/wallSkybox";
import type { SpaceWorld } from "../../lib/layout";
import type { PowerMode } from "../power";
import { applyQuadMatrix, quadMatrix } from "../plugins/playlistDeck";
import {
  WALL_CLOCK_PX,
  WALL_DECK_LIFT,
  WALL_DECK_PX,
  WALL_DECK_SHARE,
  WALL_NORMALS,
  createWallDeck,
  facedWall,
  wallQuad,
} from "../plugins/wallDeck";
import type { PluginFrame, SpacePluginContext } from "../plugins/types";
import { engine, fakeDom } from "./harness";

const frame: PluginFrame = { dt: 1 / 60, time: 1, cameraMoving: false, moving: false };
const FACES: SpaceWallFace[] = ["north", "east", "south", "west"];
/** The camera looks along (-sin yaw, -cos yaw): the yaw that faces each wall squarely. */
const YAW: Record<SpaceWallFace, number> = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 };

const room = computeSpaceRoomBounds({ minX: 0, maxX: 4000, minZ: 0, maxZ: 3000 }, { x: 2000, y: 600, z: 1500 }, 2400);

/** A real camera inside `room`, looking at `face` from its middle, a little above the floor. */
function cameraFacing(face: SpaceWallFace, yawOffset = 0, pitch = 0.1) {
  const camera = new SpaceCamera();
  camera.resize(1200, 800);
  camera.current = { x: room.cx, y: 140, z: room.cz, yaw: YAW[face] + yawOffset, pitch, distance: 900 };
  camera.goal = { ...camera.current };
  return camera;
}

function setup(roomNow: SpaceRoomBounds | null = room) {
  const camera = cameraFacing("north");
  const state = {
    mode: "idle" as PowerMode,
    room: roomNow as SpaceRoomBounds | null,
    camera,
    /** Override to make every point project like this (visibility tests). */
    projection: null as Projection | null,
    frames: 0,
  };
  const context = {
    world: () => ({ towns: [], areas: [], cards: [] }) as unknown as SpaceWorld,
    camera: {
      get current() {
        return state.camera.current;
      },
      get goal() {
        return state.camera.goal;
      },
      width: 1200,
      height: 800,
      project: (point: { x: number; y: number; z: number }) => state.projection ?? state.camera.project(point),
      get position() {
        return state.camera.position;
      },
    },
    mode: () => state.mode,
    requestFrame: () => void (state.frames += 1),
    cardRect: () => null,
    stageRect: () => null,
    presentCard: () => {},
    presentedCardId: () => null,
    presentBox: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    room: () => state.room,
  } satisfies SpacePluginContext;
  const deck = createWallDeck();
  const plugin = deck.plugin(context);
  const node = { style: {} as Record<string, string>, hidden: false } as unknown as HTMLElement;
  return { deck, plugin, state, node };
}

function matrixOf(node: HTMLElement): number[] {
  return (node.style.transform.match(/^matrix3d\((.*)\)$/)?.[1] ?? "").split(",").map(Number);
}

describe("wall deck: which wall", () => {
  it("picks the wall the camera faces, for each of the four", () => {
    for (const face of FACES) expect(facedWall(YAW[face])).toBe(face);
    // Turned 30° off north towards the west wall (yaw grows to the left): still north.
    expect(facedWall(Math.PI / 6)).toBe("north");
    expect(facedWall(-Math.PI / 6)).toBe("north");
    // Past 45° plus the margin: the next wall.
    expect(facedWall(Math.PI / 4 + 0.2)).toBe("west");
    expect(facedWall(-Math.PI / 4 - 0.2)).toBe("east");
    // Whole turns do not matter.
    expect(facedWall(YAW.south + Math.PI * 4)).toBe("south");
  });

  it("keeps its wall around 45°, so orbiting does not make it flicker", () => {
    const justPast = Math.PI / 4 + 0.01;
    expect(facedWall(justPast)).toBe("west");
    expect(facedWall(justPast, "north")).toBe("north");
    expect(facedWall(Math.PI / 4 - 0.01, "west")).toBe("west");
    expect(facedWall(Math.PI / 4 + 0.2, "north")).toBe("west");
  });
});

describe("wall deck: the panel on the wall", () => {
  it("lies on the wall's plane, centred, low on the wall, half its width", () => {
    for (const face of FACES) {
      const quad = wallQuad(room, face, WALL_DECK_PX);
      const n = WALL_NORMALS[face];
      for (const corner of quad) {
        if (n.x > 0) expect(corner.x).toBe(room.maxX);
        if (n.x < 0) expect(corner.x).toBe(room.minX);
        if (n.z > 0) expect(corner.z).toBe(room.maxZ);
        if (n.z < 0) expect(corner.z).toBe(room.minZ);
        // Inside the wall's rectangle.
        expect(corner.x).toBeGreaterThanOrEqual(room.minX);
        expect(corner.x).toBeLessThanOrEqual(room.maxX);
        expect(corner.z).toBeGreaterThanOrEqual(room.minZ);
        expect(corner.z).toBeLessThanOrEqual(room.maxZ);
        expect(corner.y).toBeGreaterThan(room.floorY);
        expect(corner.y).toBeLessThan(room.topY);
      }
      const width = Math.hypot(quad[1].x - quad[0].x, quad[1].z - quad[0].z);
      expect(width).toBeCloseTo(room.width * WALL_DECK_SHARE, 6);
      expect(quad[0].y - quad[3].y).toBeCloseTo((width * WALL_DECK_PX.height) / WALL_DECK_PX.width, 6);
      // Bottom just above the floor; centred on the wall.
      expect(quad[3].y).toBeCloseTo(room.floorY + room.height * WALL_DECK_LIFT, 6);
      expect((quad[0].x + quad[1].x) / 2).toBeCloseTo(n.x ? quad[0].x : room.cx, 6);
      expect((quad[0].z + quad[1].z) / 2).toBeCloseTo(n.z ? quad[0].z : room.cz, 6);
    }
  });

  it("draws the clock alone at the same scale, centred on the same spot", () => {
    const full = wallQuad(room, "north", WALL_DECK_PX);
    const clock = wallQuad(room, "north", WALL_CLOCK_PX);
    const scale = (full[1].x - full[0].x) / WALL_DECK_PX.width;
    expect(clock[1].x - clock[0].x).toBeCloseTo(WALL_CLOCK_PX.width * scale, 6);
    expect(clock[0].y - clock[3].y).toBeCloseTo(WALL_CLOCK_PX.height * scale, 6);
    expect(clock[3].y).toBe(full[3].y);
    expect((clock[0].x + clock[1].x) / 2).toBeCloseTo((full[0].x + full[1].x) / 2, 6);
  });

  it("reads left to right and maps the box's corners exactly onto the wall, seen from inside", () => {
    for (const face of FACES) {
      for (const offset of [-0.6, 0, 0.6]) {
        const camera = cameraFacing(face, offset);
        const p = wallQuad(room, face, WALL_DECK_PX).map((c) => camera.project(c));
        expect(p.every((c) => c.visible)).toBe(true);
        expect(p[1].x).toBeGreaterThan(p[0].x); // not mirrored
        expect(p[3].y).toBeGreaterThan(p[0].y); // top above bottom
        const m = quadMatrix(WALL_DECK_PX.width, WALL_DECK_PX.height, [p[0], p[1], p[2], p[3]]);
        const box = [
          [0, 0],
          [WALL_DECK_PX.width, 0],
          [WALL_DECK_PX.width, WALL_DECK_PX.height],
          [0, WALL_DECK_PX.height],
        ];
        box.forEach(([x, y], i) => {
          const got = applyQuadMatrix(m, x, y);
          expect(got.x).toBeCloseTo(p[i].x, 4);
          expect(got.y).toBeCloseTo(p[i].y, 4);
        });
        // A point in the middle of the panel lands on the wall where the middle projects.
        const q = wallQuad(room, face, WALL_DECK_PX);
        const middle = camera.project({
          x: (q[0].x + q[2].x) / 2,
          y: (q[0].y + q[2].y) / 2,
          z: (q[0].z + q[2].z) / 2,
        });
        const centre = applyQuadMatrix(m, WALL_DECK_PX.width / 2, WALL_DECK_PX.height / 2);
        expect(centre.x).toBeCloseTo(middle.x, 4);
        expect(centre.y).toBeCloseTo(middle.y, 4);
      }
    }
  });
});

describe("wall deck plugin", () => {
  it("shows on the faced wall in the 4-walls room and follows the camera round", () => {
    const { deck, plugin, state, node } = setup();
    deck.setNode(node);
    expect(node.hidden).toBe(true); // until a frame places it
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(false);
    const north = matrixOf(node);
    expect(north).toHaveLength(16);
    const p = wallQuad(room, "north", WALL_CLOCK_PX).map((c) => state.camera.project(c));
    const topLeft = applyQuadMatrix(north, 0, 0);
    expect(topLeft.x).toBeCloseTo(p[0].x, 2);
    expect(topLeft.y).toBeCloseTo(p[0].y, 2);

    // Orbit to face the east wall: the panel moves there.
    state.camera = cameraFacing("east");
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(false);
    const pe = wallQuad(room, "east", WALL_CLOCK_PX).map((c) => state.camera.project(c));
    const east = applyQuadMatrix(matrixOf(node), WALL_CLOCK_PX.width, WALL_CLOCK_PX.height);
    expect(east.x).toBeCloseTo(pe[2].x, 2);
    expect(east.y).toBeCloseTo(pe[2].y, 2);
  });

  it("grows to the full panel when a playlist plays, asking for one frame", () => {
    const { deck, plugin, state, node } = setup();
    deck.setNode(node);
    plugin.onFrame?.(frame);
    const before = state.frames;
    deck.setSize(WALL_DECK_PX);
    expect(state.frames).toBe(before + 1);
    deck.setSize({ ...WALL_DECK_PX }); // same size: no frame
    expect(state.frames).toBe(before + 1);
    plugin.onFrame?.(frame);
    const m = matrixOf(node);
    const p = wallQuad(room, "north", WALL_DECK_PX).map((c) => state.camera.project(c));
    const corner = applyQuadMatrix(m, WALL_DECK_PX.width, 0);
    expect(corner.x).toBeCloseTo(p[1].x, 2);
    expect(corner.y).toBeCloseTo(p[1].y, 2);
    // Drawing frames never asks for more frames.
    for (let i = 0; i < 5; i++) plugin.onFrame?.(frame);
    expect(state.frames).toBe(before + 1);
  });

  it("hides without walls, in other wall shapes, frozen, edge-on, behind or outside", () => {
    const { deck, plugin, state, node } = setup();
    deck.setNode(node);
    const shown = () => {
      plugin.onFrame?.(frame);
      return !node.hidden;
    };
    expect(shown()).toBe(true);

    state.room = null; // walls off (or no wallpaper drawn)
    expect(shown()).toBe(false);
    state.room = { ...room, shape: "cylinder" };
    expect(shown()).toBe(false);
    state.room = { ...room, shape: "dome" };
    expect(shown()).toBe(false);
    state.room = room;
    expect(shown()).toBe(true);

    state.mode = "frozen";
    expect(shown()).toBe(false);
    state.mode = "background";
    expect(shown()).toBe(true);
    plugin.onModeChange?.("frozen");
    expect(node.hidden).toBe(true);
    expect(shown()).toBe(true);

    state.projection = { x: 600, y: 400, scale: 1, depth: 900, visible: false };
    expect(shown()).toBe(false); // behind the camera
    state.projection = { x: 600, y: 400, scale: 1, depth: 900, visible: true };
    expect(shown()).toBe(false); // edge-on: no size on screen
    state.projection = { x: -500, y: 400, scale: 1, depth: 900, visible: true };
    expect(shown()).toBe(false); // off screen
    state.projection = null;
    expect(shown()).toBe(true);

    // Looking almost straight down at the floor: the wall is out of sight.
    state.camera = cameraFacing("north", 0, 1.48);
    state.camera.current.distance = 300;
    expect(shown()).toBe(false);

    // A camera outside the room would see the wall's back: never drawn.
    state.camera = cameraFacing("north");
    state.camera.current = { ...state.camera.current, z: room.minZ - 2000 };
    expect(shown()).toBe(false);

    plugin.dispose();
    expect(node.hidden).toBe(true);
  });

  it("runs as an engine plugin and reads the room the walls were drawn with", () => {
    fakeWalls.shape = "box";
    fakeWalls.on = true;
    const { e, fake } = engine();
    let ctx: SpacePluginContext | null = null;
    e.addPlugin((context) => {
      ctx = context;
      return { id: "probe", dispose: () => {} };
    });
    const deck = createWallDeck();
    e.addPlugin(deck.plugin);
    const { dom } = fakeDom(e.getWorld().cards.map((c) => c.id));
    (dom as unknown as { skyboxCanvas: object }).skyboxCanvas = { width: 0, height: 0 };
    e.attach(dom);
    const node = { style: {} as Record<string, string>, hidden: false } as unknown as HTMLElement;
    deck.setNode(node);
    fake.advance(1000);

    const drawn = (ctx as SpacePluginContext | null)?.room();
    expect(drawn?.shape).toBe("box");
    expect(drawn!.maxX - drawn!.minX).toBeCloseTo(drawn!.width, 6);
    expect(node.hidden).toBe(false);
    expect(node.style.transform).toMatch(/^matrix3d\(/);

    // Switch the room to the curved wall: hidden on the next frame.
    fakeWalls.shape = "cylinder";
    e.setWalls({ enabled: true, shape: "cylinder", fit: "center", walls: null, dome: null });
    fake.advance(1000);
    expect((ctx as SpacePluginContext | null)?.room()?.shape).toBe("cylinder");
    expect(node.hidden).toBe(true);

    // Walls off: no room.
    fakeWalls.on = false;
    e.setWalls({ enabled: false, shape: "box", fit: "center", walls: null, dome: null });
    fake.advance(1000);
    expect((ctx as SpacePluginContext | null)?.room()).toBeNull();
    expect(node.hidden).toBe(true);

    fakeWalls.on = true;
    fakeWalls.shape = "box";
    e.setWalls({ enabled: true, shape: "box", fit: "center", walls: null, dome: null });
    fake.advance(1000);
    expect(node.hidden).toBe(false);
    e.detach();
    expect(node.hidden).toBe(true);
    expect((ctx as SpacePluginContext | null)?.room()).toBeNull();
    e.dispose();
  });
});
