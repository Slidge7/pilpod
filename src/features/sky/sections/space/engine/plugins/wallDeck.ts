import type { Projection } from "../../lib/camera";
import type { SpaceRoomBounds, SpaceWallFace } from "../../lib/wallSkybox";
import { quadMatrix } from "./playlistDeck";
import type { SpacePlugin, SpacePluginContext, SpacePluginFactory } from "./types";

/**
 * The wall deck plugin (plans/SPACE_ENGINE.md §6.2, SPACE-103): in the 4-walls room
 * (walls on, shape "box"), the wall the camera faces shows a clock and, while a playlist
 * plays, the same playlist controls as the floor deck.
 *
 * Owner decisions (2026-11-26): the wall the camera faces most directly (it changes as
 * you orbit); the clock always shows there; the panel is large (half the wall's width),
 * centred, low on the wall just above the floor.
 *
 * Same technique as the floor deck: React renders the panel at a fixed CSS size and hands
 * its node over; this maps the node's rectangle onto the panel's four projected corners on
 * the wall with a CSS `matrix3d` homography. A wall is a plane, so the perspective is
 * exact and the buttons stay clickable where they are drawn. Placed only on frames the
 * engine draws anyway; it asks for one frame when its node or size changes, never more.
 */

export type WallDeck = {
  plugin: SpacePluginFactory;
  /** The node's current size in CSS px: `WALL_CLOCK_PX` alone, `WALL_DECK_PX` with the controls. */
  setSize: (size: { width: number; height: number }) => void;
  /** The panel's root node, from React's ref. */
  setNode: (node: HTMLElement | null) => void;
};

export const WALL_DECK_PLUGIN_ID = "wall-deck";

/** The clock alone, in CSS px (SpaceWallDeck.css). */
export const WALL_CLOCK_PX = { width: 280, height: 120 };
/** The clock with the playlist controls, in CSS px (SpaceWallDeck.css). */
export const WALL_DECK_PX = { width: 760, height: 200 };
/** The full panel (clock + controls) spans this share of the wall's width. */
export const WALL_DECK_SHARE = 0.5;
/** Gap between the floor and the panel's bottom edge, as a share of the wall's height. */
export const WALL_DECK_LIFT = 0.04;
/** Another wall must face the camera this much more directly before the panel moves to it. */
const SWITCH_MARGIN = 0.06;
/** Hide when the panel is thinner than this on screen (seen edge-on) (px). */
const MIN_SCREEN_SIZE = 18;

type Vec = { x: number; y: number; z: number };

/** A wall's outward normal on the floor (wallSkybox.ts: north is z = minZ, east x = maxX). */
export const WALL_NORMALS: Record<SpaceWallFace, { x: number; z: number }> = {
  north: { x: 0, z: -1 },
  east: { x: 1, z: 0 },
  south: { x: 0, z: 1 },
  west: { x: -1, z: 0 },
};
const FACES: readonly SpaceWallFace[] = ["north", "east", "south", "west"];

/** The panel's four corners on the wall, in world units: top-left, top-right, bottom-right, bottom-left. */
export type WallQuad = [Vec, Vec, Vec, Vec];

/**
 * The wall the camera looks at most directly, from its yaw (the camera looks along
 * (-sin yaw, -cos yaw), lib/camera.ts). `current` keeps its wall until another one faces
 * the camera clearly more, so the panel does not flicker between two walls at 45°.
 */
export function facedWall(yaw: number, current: SpaceWallFace | null = null): SpaceWallFace {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const score = (face: SpaceWallFace) => fx * WALL_NORMALS[face].x + fz * WALL_NORMALS[face].z;
  let best: SpaceWallFace = FACES[0];
  for (const face of FACES) if (score(face) > score(best)) best = face;
  if (current && current !== best && score(best) - score(current) < SWITCH_MARGIN) return current;
  return best;
}

/**
 * The panel on a wall of the room: centred on the wall, `WALL_DECK_LIFT` above the floor,
 * scaled so the full panel spans `WALL_DECK_SHARE` of the wall; a smaller node (the clock
 * alone) keeps the same scale, so the clock is the same size either way. Corners read left
 * to right for someone facing the wall from inside the room.
 */
export function wallQuad(
  room: Pick<SpaceRoomBounds, "minX" | "maxX" | "minZ" | "maxZ" | "floorY" | "height" | "width">,
  face: SpaceWallFace,
  size: { width: number; height: number },
): WallQuad {
  const n = WALL_NORMALS[face];
  const cx = (room.minX + room.maxX) / 2;
  const cz = (room.minZ + room.maxZ) / 2;
  // The wall's middle on the floor, and its rightward direction seen from inside.
  const mx = n.x > 0 ? room.maxX : n.x < 0 ? room.minX : cx;
  const mz = n.z > 0 ? room.maxZ : n.z < 0 ? room.minZ : cz;
  const rx = -n.z;
  const rz = n.x;
  const scale = (room.width * WALL_DECK_SHARE) / WALL_DECK_PX.width;
  const half = (size.width * scale) / 2;
  const bottom = room.floorY + room.height * WALL_DECK_LIFT;
  const top = bottom + size.height * scale;
  const at = (along: number, y: number): Vec => ({ x: mx + rx * along, y, z: mz + rz * along });
  return [at(-half, top), at(half, top), at(half, bottom), at(-half, bottom)];
}

export function createWallDeck(): WallDeck {
  let ctx: SpacePluginContext | null = null;
  let node: HTMLElement | null = null;
  let size = WALL_CLOCK_PX;
  let face: SpaceWallFace | null = null;
  let lastTransform = "";
  let lastHidden: boolean | null = null;

  const setHidden = (hidden: boolean) => {
    if (!node || hidden === lastHidden) return;
    node.hidden = lastHidden = hidden;
  };

  const place = () => {
    if (!ctx || !node) return;
    const room = ctx.room();
    if (!room || room.shape !== "box" || ctx.mode() === "frozen") return setHidden(true);
    const { camera } = ctx;
    face = facedWall(camera.current.yaw, face);
    const n = WALL_NORMALS[face];
    const quad = wallQuad(room, face, size);
    // The camera stays inside the room (wallSkybox.ts grows it); seen from outside, hide.
    const pos = camera.position;
    if ((pos.x - quad[2].x) * n.x + (pos.z - quad[2].z) * n.z >= 0) return setHidden(true);
    const p: Projection[] = quad.map((corner) => camera.project(corner));
    if (p.some((corner) => !corner.visible)) return setHidden(true);
    const minX = Math.min(p[0].x, p[1].x, p[2].x, p[3].x);
    const maxX = Math.max(p[0].x, p[1].x, p[2].x, p[3].x);
    const minY = Math.min(p[0].y, p[1].y, p[2].y, p[3].y);
    const maxY = Math.max(p[0].y, p[1].y, p[2].y, p[3].y);
    const offscreen = maxX < 0 || minX > camera.width || maxY < 0 || minY > camera.height;
    if (offscreen || maxX - minX < MIN_SCREEN_SIZE || maxY - minY < MIN_SCREEN_SIZE) return setHidden(true);
    // Mirrored on screen would mean looking at the wall's back: never draw text that way.
    if (p[1].x - p[0].x <= 0) return setHidden(true);

    const m = quadMatrix(size.width, size.height, [p[0], p[1], p[2], p[3]]);
    // The perspective terms (3 and 7) are tiny: they keep more decimals.
    const transform = `matrix3d(${m.map((v, i) => (Number.isInteger(v) ? v : v.toFixed(i === 3 || i === 7 ? 12 : 6))).join(",")})`;
    if (transform !== lastTransform) node.style.transform = lastTransform = transform;
    setHidden(false);
  };

  const plugin: SpacePlugin = {
    id: WALL_DECK_PLUGIN_ID,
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
    setSize(next) {
      if (next.width === size.width && next.height === size.height) return;
      size = { width: next.width, height: next.height };
      ctx?.requestFrame();
    },
    setNode(next) {
      if (next === node) return;
      node = next;
      lastTransform = "";
      lastHidden = null;
      if (node) {
        // Hidden until the next frame puts it on the wall.
        setHidden(true);
        ctx?.requestFrame();
      }
    },
  };
}
