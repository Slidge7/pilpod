import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import type { SpaceWorld } from "../../lib/layout";
import type { Projection } from "../../lib/camera";
import type { PowerMode } from "../power";
import {
  DECK_MARGIN,
  DECK_MIN_WIDTH,
  DECK_PX,
  DECK_WORLD,
  applyQuadMatrix,
  createPlaylistDeck,
  floorQuad,
  quadMatrix,
  type FloorQuad,
} from "../plugins/playlistDeck";
import type { PluginFrame, SpacePluginContext } from "../plugins/types";
import { engine, fakeDom } from "./harness";

/** A camera high above (1400, 0, 2900) looking down a little: x to the right, z down the screen. */
function lookDown(point: { x: number; y: number; z: number }): Projection {
  const depth = 3000 - (point.z - 2900) * 0.5;
  const scale = 1200 / depth;
  return {
    x: 600 + (point.x - 1400) * scale,
    y: 400 + (point.z - 2900) * scale * 0.6,
    scale,
    depth,
    visible: depth > 0,
  };
}

const frame: PluginFrame = { dt: 1 / 60, time: 1, cameraMoving: false, moving: false };
const area = { id: "pl:1", x: 1000, z: 2000, w: 800, d: 600, hue: 200, playlist: { id: "p1" } };

function setup() {
  const state = {
    mode: "idle" as PowerMode,
    /** Override to make every point project like this (visibility tests). */
    projection: null as Projection | null,
    position: { x: 1400, y: 900, z: 5000 },
    frames: 0,
    projected: [] as { x: number; y: number; z: number }[],
  };
  const context = {
    world: () => ({ towns: [], areas: [area], cards: [] }) as unknown as SpaceWorld,
    camera: {
      current: {} as never,
      goal: {} as never,
      width: 1200,
      height: 800,
      project: (point: { x: number; y: number; z: number }) => {
        state.projected.push(point);
        return state.projection ?? lookDown(point);
      },
      get position() {
        return state.position;
      },
    },
    mode: () => state.mode,
    requestFrame: () => void (state.frames += 1),
    cardRect: () => null,
    stageRect: () => null,
    presentCard: () => {},
    presentedCardId: () => null,
    presentBox: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    room: () => null,
  } satisfies SpacePluginContext;
  const deck = createPlaylistDeck();
  const plugin = deck.plugin(context);
  const node = { style: {} as Record<string, string>, hidden: false } as unknown as HTMLElement;
  return { deck, plugin, state, node };
}

describe("playlist deck on the floor", () => {
  it("maps the box's corners exactly onto any screen quad", () => {
    const quads = [
      [
        { x: 10, y: 20 },
        { x: 410, y: 20 },
        { x: 410, y: 160 },
        { x: 10, y: 160 },
      ],
      [
        { x: 300, y: 200 },
        { x: 700, y: 210 },
        { x: 820, y: 420 },
        { x: 180, y: 400 },
      ],
    ] as const;
    for (const quad of quads) {
      const m = quadMatrix(360, 120, quad);
      const corners = [
        [0, 0],
        [360, 0],
        [360, 120],
        [0, 120],
      ];
      corners.forEach(([x, y], i) => {
        const got = applyQuadMatrix(m, x, y);
        expect(got.x).toBeCloseTo(quad[i].x, 6);
        expect(got.y).toBeCloseTo(quad[i].y, 6);
      });
    }
  });

  /** Every corner at least DECK_MARGIN inside the area (with a hair of float slack). */
  function expectInside(
    quad: NonNullable<ReturnType<typeof floorQuad>>,
    a: { x: number; z: number; w: number; d: number },
  ) {
    const slack = 1e-9;
    for (const c of quad) {
      expect(c.x).toBeGreaterThanOrEqual(a.x + DECK_MARGIN - slack);
      expect(c.x).toBeLessThanOrEqual(a.x + a.w - DECK_MARGIN + slack);
      expect(c.z).toBeGreaterThanOrEqual(a.z + DECK_MARGIN - slack);
      expect(c.z).toBeLessThanOrEqual(a.z + a.d - DECK_MARGIN + slack);
      expect(c.y).toBe(4);
    }
  }
  const side = (q: NonNullable<ReturnType<typeof floorQuad>>, i: number, j: number) =>
    Math.hypot(q[j].x - q[i].x, q[j].z - q[i].z);

  it("lies inside the district along the edge nearest the camera, reading left to right", () => {
    const a = { x: 0, z: 0, w: 1000, d: 800 };
    const right = () => true;
    const south = floorQuad(a, { x: 500, z: 5000 }, right)!;
    // Near side (bottom of the text) sits DECK_MARGIN in from the edge, far side deeper in.
    expect(south[3].z).toBe(800 - DECK_MARGIN);
    expect(south[0].z).toBe(800 - DECK_MARGIN - DECK_WORLD.depth);
    expect(side(south, 0, 1)).toBe(DECK_WORLD.width);
    expect((south[0].x + south[1].x) / 2).toBe(500); // centred on the edge
    const east = floorQuad(a, { x: 5000, z: 400 }, right)!;
    expect(east[3].x).toBe(1000 - DECK_MARGIN);
    expect(east[0].x).toBe(1000 - DECK_MARGIN - DECK_WORLD.depth);
    // When "rightward" says no, left and right swap.
    const flipped = floorQuad(a, { x: 500, z: 5000 }, () => false)!;
    expect(flipped[0].x).toBe(south[1].x);
    expect(flipped[0].y).toBe(4);
  });

  it("stays inside the district from every side, for every district size the layout makes", () => {
    // Districts are columns x 320 + 120 wide and rows x 440 + 180 deep (lib/layout.ts),
    // plus odd sizes; the camera goes round each one, near and far.
    const sizes: [number, number][] = [];
    for (const columns of [2, 3, 4, 5])
      for (const rows of [1, 2, 3, 6]) sizes.push([columns * 320 + 120, rows * 440 + 180]);
    sizes.push([408, 408], [500, 2000], [2000, 500], [760, 620], [3000, 3000]);
    let drawn = 0;
    for (const [w, d] of sizes) {
      const a = { x: -300, z: 1200, w, d };
      const cx = a.x + w / 2;
      const cz = a.z + d / 2;
      for (let step = 0; step < 16; step++) {
        const angle = (step / 16) * Math.PI * 2;
        for (const reach of [w + d, 4 * (w + d)]) {
          const camera = { x: cx + Math.cos(angle) * reach, z: cz + Math.sin(angle) * reach };
          for (const right of [() => true, () => false]) {
            const quad = floorQuad(a, camera, right);
            if (!quad) continue;
            drawn++;
            expectInside(quad, a);
            // 3:1 like the node, never wider than DECK_WORLD, never narrower than the minimum.
            expect(side(quad, 0, 1) / side(quad, 1, 2)).toBeCloseTo(DECK_WORLD.width / DECK_WORLD.depth, 9);
            expect(side(quad, 0, 1)).toBeLessThanOrEqual(DECK_WORLD.width + 1e-9);
            expect(side(quad, 0, 1)).toBeGreaterThanOrEqual(DECK_MIN_WIDTH);
          }
        }
      }
    }
    // Every one of these districts is big enough for the minimum mat.
    expect(drawn).toBe(sizes.length * 16 * 2 * 2);
  });

  it("picks the edge facing the camera on each of the four sides", () => {
    const a = { x: 0, z: 0, w: 1400, d: 1000 };
    const right = () => true;
    const cases = [
      { camera: { x: 700, z: 9000 }, near: (q: FloorQuad) => q[3].z, expected: 1000 - DECK_MARGIN },
      { camera: { x: 700, z: -9000 }, near: (q: FloorQuad) => q[3].z, expected: DECK_MARGIN },
      { camera: { x: 9000, z: 500 }, near: (q: FloorQuad) => q[3].x, expected: 1400 - DECK_MARGIN },
      { camera: { x: -9000, z: 500 }, near: (q: FloorQuad) => q[3].x, expected: DECK_MARGIN },
    ];
    for (const { camera, near, expected } of cases) {
      const quad = floorQuad(a, camera, right)!;
      expect(near(quad)).toBe(expected);
      expectInside(quad, a);
    }
  });

  it("shrinks to fit a short edge or a shallow district, and gives up below the minimum", () => {
    const right = () => true;
    // Short edge: 600 wide leaves 552 between the margins; depth follows at 3:1.
    const short = floorQuad({ x: 0, z: 0, w: 600, d: 1000 }, { x: 300, z: 5000 }, right)!;
    expect(side(short, 0, 1)).toBeCloseTo(600 - 2 * DECK_MARGIN, 9);
    expect(side(short, 1, 2)).toBeCloseTo((600 - 2 * DECK_MARGIN) / 3, 9);
    expectInside(short, { x: 0, z: 0, w: 600, d: 1000 });
    // Shallow district: 200 deep leaves 152, so the mat is 456 wide even on a long edge.
    const shallow = floorQuad({ x: 0, z: 0, w: 2000, d: 200 }, { x: 1000, z: 5000 }, right)!;
    expect(side(shallow, 1, 2)).toBeCloseTo(200 - 2 * DECK_MARGIN, 9);
    expect(side(shallow, 0, 1)).toBeCloseTo((200 - 2 * DECK_MARGIN) * 3, 9);
    expectInside(shallow, { x: 0, z: 0, w: 2000, d: 200 });
    // Exactly the minimum still fits; anything smaller gets no mat.
    const exact = { x: 0, z: 0, w: DECK_MIN_WIDTH + 2 * DECK_MARGIN, d: 1000 };
    expect(side(floorQuad(exact, { x: 200, z: 5000 }, right)!, 0, 1)).toBeCloseTo(DECK_MIN_WIDTH, 9);
    expect(floorQuad({ ...exact, w: exact.w - 1 }, { x: 200, z: 5000 }, right)).toBeNull();
    expect(floorQuad({ x: 0, z: 0, w: 300, d: 300 }, { x: 150, z: 5000 }, right)).toBeNull();
    expect(floorQuad({ x: 0, z: 0, w: 0, d: 0 }, { x: 0, z: 5000 }, right)).toBeNull();
  });

  it("hides the deck when its district is too small for the mat", () => {
    const { deck, plugin, node } = setup();
    const style = node.style as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void };
    style.setProperty = (k, v) => void (style[k] = v);
    deck.setNode(node);
    deck.setPlaylist("p1");
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(false);
    const saved = { w: area.w, d: area.d };
    area.w = 300;
    area.d = 300;
    try {
      plugin.onFrame?.(frame);
      expect(node.hidden).toBe(true);
    } finally {
      Object.assign(area, saved);
    }
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(false);
  });

  it("is laid on the floor while its playlist plays, and hidden otherwise", () => {
    const { deck, plugin, state, node } = setup();
    const style = node.style as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void };
    style.setProperty = (k, v) => void (style[k] = v);
    deck.setNode(node);
    expect(node.hidden).toBe(true);
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(true); // nothing plays

    deck.setPlaylist("p1");
    expect(state.frames).toBeGreaterThan(0);
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(false);
    expect(style["--deck-hue"]).toBe("200");
    const m = (style.transform.match(/^matrix3d\((.*)\)$/)?.[1] ?? "").split(",").map(Number);
    expect(m).toHaveLength(16);
    // The box's top-left lands where the mat's far-left corner projects.
    const onScreenRight = (o: { x: number; y: number; z: number }, t: { x: number; y: number; z: number }) =>
      lookDown({ x: o.x + t.x * 100, y: o.y, z: o.z + t.z * 100 }).x >= lookDown(o).x;
    const corner = lookDown(floorQuad(area, state.position, onScreenRight)![0]);
    const got = applyQuadMatrix(m, 0, 0);
    expect(got.x).toBeCloseTo(corner.x, 3);
    expect(got.y).toBeCloseTo(corner.y, 3);
    const far = applyQuadMatrix(m, DECK_PX.width, DECK_PX.height);
    expect(far.x).toBeGreaterThan(got.x);

    state.projection = { x: 600, y: 400, scale: 1, depth: 900, visible: false };
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(true); // behind the camera
    state.projection = { x: 600, y: 400, scale: 1, depth: 900, visible: true };
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(true); // edge-on: no height on screen
    state.projection = null;
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(false);

    plugin.onModeChange?.("frozen");
    expect(node.hidden).toBe(true);
    state.mode = "background";
    plugin.onModeChange?.("background");
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(false);

    deck.setPlaylist("p2"); // not a district in Space
    plugin.onFrame?.(frame);
    expect(node.hidden).toBe(true);
    deck.setPlaylist(null);
    plugin.dispose();
    expect(node.hidden).toBe(true);
  });

  it("runs as an engine plugin and is laid on the floor when the engine draws", () => {
    const { e, fake } = engine();
    const deck = createPlaylistDeck();
    e.addPlugin(deck.plugin);
    const { dom } = fakeDom(e.getWorld().cards.map((c) => c.id));
    e.attach(dom);
    const playlistArea = e.getWorld().areas.find((a) => a.playlist);
    if (!playlistArea?.playlist) throw new Error("test world has a playlist");
    const style = {} as Record<string, string> & { setProperty: (k: string, v: string) => void };
    style.setProperty = (k, v) => void (style[k] = v);
    const node = { style, hidden: false } as unknown as HTMLElement;
    deck.setNode(node);
    deck.setPlaylist(playlistArea.playlist.id);
    e.focusArea(playlistArea.id);
    fake.advance(4000);
    expect(node.hidden).toBe(false);
    expect(style.transform).toMatch(/^matrix3d\(/);
    e.detach();
    expect(node.hidden).toBe(true);
    e.dispose();
  });
});
