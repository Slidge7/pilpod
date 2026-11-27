import type { Bounds, SpaceArea, SpaceCard, SpaceTown, SpaceWorld } from "../../lib/layout";
import { isCardPlaying } from "../../lib/playing";

/**
 * True when the new world draws exactly like the old one: same islands, districts and
 * cards in the same places, with the same colours and playing state.
 *
 * Live data rebuilds the world about once a second even when nothing visible moved
 * (a tab's title or progress changed, which the card's own DOM shows). Such an update
 * must not cost a scene frame: at rest with 1,000 cards that frame took ~11 ms.
 *
 * Everything else a card shows (title, picture, progress) is drawn by React in the
 * card's DOM node, whose size never depends on it, so the scene does not need it.
 */
export function sameScene(a: SpaceWorld, b: SpaceWorld, playingTrackKey: string | null): boolean {
  if (a === b) return true;
  if (!sameBounds(a.bounds, b.bounds)) return false;
  if (a.towns.length !== b.towns.length || a.areas.length !== b.areas.length || a.cards.length !== b.cards.length) {
    return false;
  }
  for (let i = 0; i < a.towns.length; i++) if (!sameTown(a.towns[i], b.towns[i])) return false;
  for (let i = 0; i < a.areas.length; i++) if (!sameArea(a.areas[i], b.areas[i])) return false;
  for (let i = 0; i < a.cards.length; i++) {
    if (!sameSceneCard(a.cards[i], b.cards[i], playingTrackKey)) return false;
  }
  return true;
}

function sameBounds(a: Bounds, b: Bounds): boolean {
  return a.minX === b.minX && a.maxX === b.maxX && a.minZ === b.minZ && a.maxZ === b.maxZ;
}

function sameTown(a: SpaceTown, b: SpaceTown): boolean {
  return a.id === b.id && a.x === b.x && a.z === b.z && a.w === b.w && a.d === b.d && a.hue === b.hue;
}

function sameArea(a: SpaceArea, b: SpaceArea): boolean {
  return (
    a.id === b.id &&
    a.townId === b.townId &&
    a.x === b.x &&
    a.z === b.z &&
    a.w === b.w &&
    a.d === b.d &&
    a.hue === b.hue
  );
}

function sameSceneCard(a: SpaceCard, b: SpaceCard, playingTrackKey: string | null): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.townId === b.townId &&
    a.areaId === b.areaId &&
    a.x === b.x &&
    a.y === b.y &&
    a.z === b.z &&
    a.hue === b.hue &&
    isCardPlaying(a, playingTrackKey) === isCardPlaying(b, playingTrackKey)
  );
}

/** Same ids in two "matching search" sets (null means no search). */
export function sameIds(a: ReadonlySet<string> | null, b: ReadonlySet<string> | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}
