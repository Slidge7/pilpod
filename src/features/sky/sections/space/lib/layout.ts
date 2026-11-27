import type { BrowserTab, DetectedBrowser } from "../../../../../types/media";
import type { MediaItem, Playlist } from "../../../../vault";
import { visibleTabs } from "../../../data/browserStats";
import { browserDisplayLabel } from "../../../../media-dashboard";
import { groupTabsByWindow } from "../../../../../shared/groupTabsByWindow";
import { hueFor } from "../../../ui/hue";

export const CARD_WIDTH = 264;
export const CARD_HEIGHT = 270;
export const CARD_Y = 190;
export const MIN_CARD_Y = 120;
export const MAX_CARD_Y = 960;
export type Point = { x: number; y: number; z: number };
export type Rect = { x: number; z: number; w: number; d: number };
export type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number };
export type SpaceCard = Point & { id: string; areaId: string; townId: string; hue: number } & (
    { kind: "tab"; tab: BrowserTab; browser: DetectedBrowser } | { kind: "track"; item: MediaItem; playlist: Playlist }
  );
export type SpaceArea = Rect & {
  id: string;
  townId: string;
  label: string;
  hue: number;
  cardIds: string[];
  playlist?: Playlist;
};
export type SpaceTown = Rect & {
  id: string;
  label: string;
  hue: number;
  browser?: DetectedBrowser;
  areaIds: string[];
  count: number;
};
export type SpaceWorld = { towns: SpaceTown[]; areas: SpaceArea[]; cards: SpaceCard[]; bounds: Bounds };
export type CardPositions = Record<string, { x: number; y?: number; z: number }>;

function dimensions(count: number): { columns: number; w: number; d: number } {
  const columns = Math.min(5, Math.max(2, Math.ceil(Math.sqrt(Math.max(1, count)))));
  return { columns, w: columns * 320 + 120, d: Math.max(1, Math.ceil(count / columns)) * 440 + 180 };
}

/** Geometry is independent of playback ticks and filters. A tab belongs to its real browser/window. */
export function buildSpaceWorld(
  browsers: readonly DetectedBrowser[],
  playlists: readonly Playlist[],
  media: readonly MediaItem[],
  positions: CardPositions = {},
): SpaceWorld {
  const towns: SpaceTown[] = [],
    areas: SpaceArea[] = [],
    cards: SpaceCard[] = [];
  const mediaById = new Map(media.map((item) => [item.id, item]));
  type District = { id: string; label: string; tabs?: BrowserTab[]; playlist?: Playlist; tracks?: MediaItem[] };
  const sources: { id: string; label: string; browser?: DetectedBrowser; districts: District[] }[] = [...browsers]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((browser) => ({
      id: `browser:${browser.id}`,
      label:
        browserDisplayLabel(browser) === browser.displayName
          ? browser.displayName
          : `${browser.displayName} · ${browserDisplayLabel(browser)}`,
      browser,
      districts: groupTabsByWindow(visibleTabs(browser))
        .sort((a, b) => a.windowId - b.windowId)
        .map((group, index) => ({
          id: `window:${browser.id}:${group.windowId}`,
          label: `Window ${index + 1}${group.focused ? " · Focused" : ""}`,
          tabs: [...group.tabs].sort((a, b) => (a.index ?? a.tabId) - (b.index ?? b.tabId)),
        })),
    }));
  sources.push({
    id: "playlists",
    label: "Playlists",
    districts: [...playlists]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((playlist) => ({
        id: `playlist:${playlist.id}`,
        label: playlist.name,
        playlist,
        tracks: playlist.itemIds.flatMap((id) => {
          const item = mediaById.get(id);
          return item ? [item] : [];
        }),
      })),
  });

  // Pack complete towns into shelves; districts stay inside their town, even when empty.
  const maxShelf = Math.max(4800, Math.ceil(Math.sqrt(sources.length)) * 2400);
  let townX = 0,
    townZ = 0,
    shelfDepth = 0;
  for (const source of sources) {
    const hue = hueFor(source.label);
    const districts = source.districts.length
      ? source.districts
      : [{ id: `${source.id}:empty`, label: source.browser ? "No open windows" : "Your playlists live here" }];
    const shapes = districts.map((district) => dimensions(district.tabs?.length ?? district.tracks?.length ?? 0));
    const districtColumns = Math.min(2, districts.length);
    const columnWidths = Array.from({ length: districtColumns }, (_, col) =>
      Math.max(...shapes.filter((_, i) => i % districtColumns === col).map((shape) => shape.w)),
    );
    const rowDepths = Array.from({ length: Math.ceil(districts.length / districtColumns) }, (_, row) =>
      Math.max(...shapes.slice(row * districtColumns, (row + 1) * districtColumns).map((shape) => shape.d)),
    );
    const w = columnWidths.reduce((a, b) => a + b, 0) + (districtColumns - 1) * 100 + 200;
    const d = rowDepths.reduce((a, b) => a + b, 0) + (rowDepths.length - 1) * 100 + 260;
    if (townX > 0 && townX + w > maxShelf) {
      townX = 0;
      townZ += shelfDepth + 440;
      shelfDepth = 0;
    }
    const town: SpaceTown = {
      id: source.id,
      label: source.label,
      hue,
      browser: source.browser,
      x: townX,
      z: townZ,
      w,
      d,
      areaIds: [],
      count: 0,
    };
    towns.push(town);
    districts.forEach((district, index) => {
      const col = index % districtColumns,
        row = Math.floor(index / districtColumns),
        shape = shapes[index];
      const x = townX + 100 + columnWidths.slice(0, col).reduce((a, b) => a + b + 100, 0);
      const z = townZ + 180 + rowDepths.slice(0, row).reduce((a, b) => a + b + 100, 0);
      const area: SpaceArea = {
        id: district.id,
        townId: town.id,
        label: district.label,
        hue: district.playlist ? hueFor(district.label) : hue,
        x,
        z,
        w: shape.w,
        d: shape.d,
        cardIds: [],
        playlist: district.playlist,
      };
      areas.push(area);
      town.areaIds.push(area.id);
      const entries = district.tabs
        ? district.tabs.map((tab) => ({ kind: "tab" as const, tab, browser: source.browser! }))
        : (district.tracks ?? []).map((item) => ({ kind: "track" as const, item, playlist: district.playlist! }));
      entries.forEach((entry, itemIndex) => {
        const id =
          entry.kind === "tab"
            ? `tab:${entry.browser.id}:${entry.tab.tabId}`
            : `track:${entry.playlist.id}:${entry.item.id}`;
        const saved = positions[id];
        const place = clampCardPosition(area, {
          x: saved && Number.isFinite(saved.x) ? saved.x : 220 + (itemIndex % shape.columns) * 320,
          z: saved && Number.isFinite(saved.z) ? saved.z : 330 + Math.floor(itemIndex / shape.columns) * 440,
          y: saved && Number.isFinite(saved.y) ? saved.y : CARD_Y,
        });
        cards.push({
          id,
          areaId: area.id,
          townId: town.id,
          x: x + place.x,
          y: place.y,
          z: z + place.z,
          hue: area.hue,
          ...entry,
        });
        area.cardIds.push(id);
        town.count++;
      });
    });
    townX += w + 440;
    shelfDepth = Math.max(shelfDepth, d);
  }
  return {
    towns,
    areas,
    cards,
    bounds: {
      minX: -160,
      minZ: -160,
      maxX: Math.max(1200, ...towns.map((town) => town.x + town.w)) + 160,
      maxZ: Math.max(900, ...towns.map((town) => town.z + town.d)) + 160,
    },
  };
}

/**
 * Where a card may sit in its district: x and z relative to the district (kept off its
 * edges), y absolute (clamped to the height range). The world builder and the engine's
 * in-memory drag both use this, so a dragged card lands exactly where it is saved.
 */
export function clampCardPosition(
  area: Pick<Rect, "w" | "d">,
  position: { x: number; z: number; y?: number },
): { x: number; z: number; y: number } {
  return {
    x: Math.max(150, Math.min(area.w - 150, position.x)),
    z: Math.max(250, Math.min(area.d - 150, position.z)),
    y: Math.max(MIN_CARD_Y, Math.min(MAX_CARD_Y, position.y ?? CARD_Y)),
  };
}

export function rectBounds(rect: Rect): Bounds {
  return { minX: rect.x, minZ: rect.z, maxX: rect.x + rect.w, maxZ: rect.z + rect.d };
}
export function matchesCard(card: SpaceCard, query: string): boolean {
  const text =
    card.kind === "tab"
      ? [
          card.tab.title,
          card.tab.url,
          card.tab.media?.title,
          card.tab.media?.artist,
          card.browser.displayName,
          card.browser.profileLabel,
        ].join(" ")
      : [card.item.pageTitle, card.item.mediaTitle, card.item.artist, card.item.url, card.playlist.name].join(" ");
  return query
    .toLocaleLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => text.toLocaleLowerCase().includes(word));
}
