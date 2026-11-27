import type { Projection } from "../../lib/camera";
import type { SpaceArea } from "../../lib/layout";
import type { SpacePlugin, SpacePluginContext, SpacePluginFactory } from "./types";

/**
 * The playlist deck plugin (plans/SPACE_ENGINE.md §6.2, SPACE-58): the playing
 * playlist's controls lie on the floor, like a mat inside the district along its edge
 * nearest the camera, in the district floor's style (owner, 2026-11-26). The mat never
 * crosses the district's edges (SPACE-102).
 *
 * React renders the controls (ui/SpacePlaylistDeck.tsx) at a fixed size and hands their
 * node over; this lays the node on the floor with a CSS perspective transform
 * (`matrix3d`) that maps its rectangle exactly onto the floor quad's four projected
 * corners. The ground plane under a perspective camera is a homography, so the mapping
 * is exact and the buttons stay clickable where they are drawn.
 *
 * Playback runs in the same player as everywhere else (PilPod's player window or a
 * browser tab, owner decision 2026-11-26). The deck is placed only on frames the engine
 * draws anyway; its progress follows the playback data React already receives.
 */

export type PlaylistDeck = {
  plugin: SpacePluginFactory;
  /** The playing playlist, or null when nothing plays. */
  setPlaylist: (playlistId: string | null) => void;
  /** The controls' root node, from React's ref. */
  setNode: (node: HTMLElement | null) => void;
};

export const DECK_PLUGIN_ID = "playlist-deck";

/** The node's size in CSS px (SpacePlaylistDeck.css). */
export const DECK_PX = { width: 360, height: 120 };
/** The largest mat on the floor, in world units: same proportions as the node. */
export const DECK_WORLD = { width: 720, depth: 240 };
/** Space kept between the mat and every edge of the district (world units). */
export const DECK_MARGIN = 24;
/**
 * Narrowest mat worth drawing (world units). A district too small to hold it inside its
 * margins gets no mat at all: the deck never crosses the district's edges.
 */
export const DECK_MIN_WIDTH = 360;
/** Just above the district pad (drawn at 3). */
const FLOOR_Y = 4;
/** Hide when the mat is thinner than this on screen (looking along the floor) (px). */
const MIN_SCREEN_HEIGHT = 18;

type Vec = { x: number; y: number; z: number };

/** The four corners of the mat, in world units: far-left, far-right, near-right, near-left. */
export type FloorQuad = [Vec, Vec, Vec, Vec];

/**
 * The mat inside the district, along its edge nearest the camera, `DECK_MARGIN` in from
 * every edge. It is as wide as that edge allows (up to `DECK_WORLD.width`) and keeps the
 * node's 3:1 proportions, so a short edge or a shallow district gets a smaller mat; null
 * when even `DECK_MIN_WIDTH` does not fit. "Near" is the side by the edge, so the text
 * reads with its top towards the district's middle. `rightward` says which way along the
 * edge is to the right on screen.
 */
export function floorQuad(
  area: Pick<SpaceArea, "x" | "z" | "w" | "d">,
  camera: { x: number; z: number },
  rightward: (origin: Vec, along: Vec) => boolean,
): FloorQuad | null {
  const cx = area.x + area.w / 2;
  const cz = area.z + area.d / 2;
  // Each edge's midpoint, outward normal, length along it and the district's depth across it.
  const edges = [
    { x: cx, z: area.z + area.d, nx: 0, nz: 1, length: area.w, across: area.d },
    { x: cx, z: area.z, nx: 0, nz: -1, length: area.w, across: area.d },
    { x: area.x + area.w, z: cz, nx: 1, nz: 0, length: area.d, across: area.w },
    { x: area.x, z: cz, nx: -1, nz: 0, length: area.d, across: area.w },
  ];
  let edge = edges[0];
  let best = Infinity;
  for (const e of edges) {
    const distance = (e.x - camera.x) ** 2 + (e.z - camera.z) ** 2;
    if (distance < best) {
      best = distance;
      edge = e;
    }
  }
  const ratio = DECK_WORLD.depth / DECK_WORLD.width;
  const width = Math.min(DECK_WORLD.width, edge.length - 2 * DECK_MARGIN, (edge.across - 2 * DECK_MARGIN) / ratio);
  if (!(width >= DECK_MIN_WIDTH)) return null;
  const depth = width * ratio;
  let tx = -edge.nz;
  let tz = edge.nx;
  // Points measured from the edge's midpoint: `along` the edge, `inward` into the district.
  const at = (along: number, inward: number): Vec => ({
    x: edge.x + tx * along - edge.nx * inward,
    y: FLOOR_Y,
    z: edge.z + tz * along - edge.nz * inward,
  });
  if (!rightward(at(0, DECK_MARGIN), { x: tx, y: 0, z: tz })) {
    tx = -tx;
    tz = -tz;
  }
  const half = width / 2;
  const near = DECK_MARGIN;
  const far = DECK_MARGIN + depth;
  return [at(-half, far), at(half, far), at(half, near), at(-half, near)];
}

/**
 * CSS `matrix3d` that maps a `width` x `height` box (transform-origin 0 0) onto the
 * screen quad p0 (top-left), p1 (top-right), p2 (bottom-right), p3 (bottom-left).
 * Square-to-quad homography (Heckbert), scaled to the box.
 */
export function quadMatrix(
  width: number,
  height: number,
  p: readonly [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }],
): number[] {
  const [p0, p1, p2, p3] = p;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  let g = 0;
  let h = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
  }
  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;
  // Column-major: x' = (a·u + b·v + c) / (g·u + h·v + 1), u = px / width, v = py / height.
  return [a / width, d / width, 0, g / width, b / height, e / height, 0, h / height, 0, 0, 1, 0, p0.x, p0.y, 0, 1];
}

/** Apply a `quadMatrix` to a point of the box (for tests and checks). */
export function applyQuadMatrix(m: readonly number[], x: number, y: number): { x: number; y: number } {
  const w = m[3] * x + m[7] * y + m[15];
  return { x: (m[0] * x + m[4] * y + m[12]) / w, y: (m[1] * x + m[5] * y + m[13]) / w };
}

export function createPlaylistDeck(): PlaylistDeck {
  let ctx: SpacePluginContext | null = null;
  let playlistId: string | null = null;
  let node: HTMLElement | null = null;
  let lastTransform = "";
  let lastHue = "";
  let lastHidden: boolean | null = null;

  const setHidden = (hidden: boolean) => {
    if (!node || hidden === lastHidden) return;
    node.hidden = lastHidden = hidden;
  };

  const place = () => {
    if (!ctx || !node) return;
    const area = playlistId ? ctx.world().areas.find((a) => a.playlist?.id === playlistId) : undefined;
    if (!area || ctx.mode() === "frozen") return setHidden(true);
    const { camera } = ctx;
    const quad = floorQuad(area, camera.position, (origin, along) => {
      const a = camera.project(origin);
      const b = camera.project({ x: origin.x + along.x * 100, y: origin.y, z: origin.z + along.z * 100 });
      return b.x >= a.x;
    });
    if (!quad) return setHidden(true);
    const p: Projection[] = quad.map((corner) => camera.project(corner));
    if (p.some((corner) => !corner.visible)) return setHidden(true);
    const minX = Math.min(p[0].x, p[1].x, p[2].x, p[3].x);
    const maxX = Math.max(p[0].x, p[1].x, p[2].x, p[3].x);
    const minY = Math.min(p[0].y, p[1].y, p[2].y, p[3].y);
    const maxY = Math.max(p[0].y, p[1].y, p[2].y, p[3].y);
    const offscreen = maxX < 0 || minX > camera.width || maxY < 0 || minY > camera.height;
    if (offscreen || maxY - minY < MIN_SCREEN_HEIGHT) return setHidden(true);

    const m = quadMatrix(DECK_PX.width, DECK_PX.height, [p[0], p[1], p[2], p[3]]);
    // The perspective terms (3 and 7) are tiny: they keep more decimals.
    const transform = `matrix3d(${m.map((v, i) => (Number.isInteger(v) ? v : v.toFixed(i === 3 || i === 7 ? 12 : 6))).join(",")})`;
    if (transform !== lastTransform) node.style.transform = lastTransform = transform;
    const hue = String(area.hue);
    if (hue !== lastHue) node.style.setProperty("--deck-hue", (lastHue = hue));
    setHidden(false);
  };

  const plugin: SpacePlugin = {
    id: DECK_PLUGIN_ID,
    onFrame: place,
    onModeChange: (mode) => {
      if (mode === "frozen") setHidden(true);
    },
    dispose: () => {
      setHidden(true);
      ctx = null;
    },
  };

  return {
    plugin: (context) => {
      ctx = context;
      return plugin;
    },
    setPlaylist(id) {
      if (id === playlistId) return;
      playlistId = id;
      if (!id) setHidden(true);
      ctx?.requestFrame();
    },
    setNode(next) {
      if (next === node) return;
      node = next;
      lastTransform = "";
      lastHue = "";
      lastHidden = null;
      if (node) {
        // Hidden until the next frame lays it on the floor.
        setHidden(true);
        ctx?.requestFrame();
      }
    },
  };
}
