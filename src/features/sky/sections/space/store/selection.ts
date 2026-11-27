import { matchesCard, type SpaceCard, type SpaceWorld } from "../lib/layout";

/**
 * What the user has picked in Space: a browser (town) or district (area), a focused
 * card, the search text, and whether the camera is circling.
 *
 * One store, written by the engine (commands and the render loop) and read by React
 * through `subscribe` / `get`. The changes themselves are pure functions below, so
 * every rule (toggle, step, search, intents, a browser disappearing) is tested
 * without React or a canvas.
 */

export type SelectionState = {
  townId: string | null;
  areaId: string | null;
  focusedCardId: string | null;
  query: string;
  /** Mirrors the camera; set by the engine, read by the HUD. */
  orbiting: boolean;
};

export const EMPTY_SELECTION: SelectionState = {
  townId: null,
  areaId: null,
  focusedCardId: null,
  query: "",
  orbiting: false,
};

export type SelectionStore = {
  get: () => SelectionState;
  set: (next: SelectionState) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createSelectionStore(initial: SelectionState = EMPTY_SELECTION): SelectionStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      if (sameSelection(state, next)) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function sameSelection(a: SelectionState, b: SelectionState): boolean {
  return (
    a.townId === b.townId &&
    a.areaId === b.areaId &&
    a.focusedCardId === b.focusedCardId &&
    a.query === b.query &&
    a.orbiting === b.orbiting
  );
}

// ── Derived values ──────────────────────────────────────────────────────────────

/** Ids of cards matching the search, or null when there is no search. */
export function matchingIds(world: SpaceWorld, query: string): ReadonlySet<string> | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  return new Set(world.cards.filter((card) => matchesCard(card, trimmed)).map((card) => card.id));
}

/** Cards Tab / the stepper move between: the selected browser's, filtered by search. */
export function navigableCards(
  world: SpaceWorld,
  state: SelectionState,
  matching: ReadonlySet<string> | null,
): SpaceCard[] {
  let list = state.townId ? world.cards.filter((card) => card.townId === state.townId) : world.cards;
  if (matching) list = list.filter((card) => matching.has(card.id));
  return list;
}

// ── Changes ─────────────────────────────────────────────────────────────────────

/** Select a browser or the Playlists town; card focus and district are cleared. */
export function selectTown(state: SelectionState, townId: string): SelectionState {
  return { ...state, townId, areaId: null, focusedCardId: null };
}

/**
 * The dock / sign / minimap click: select the town, or unselect it when it is already
 * the selection (and no district inside it is).
 */
export function toggleTown(state: SelectionState, townId: string): { state: SelectionState; selected: boolean } {
  if (state.townId === townId && !state.areaId) {
    return { state: { ...state, townId: null, areaId: null, focusedCardId: null }, selected: false };
  }
  return { state: selectTown(state, townId), selected: true };
}

/** Select a district (window or playlist); its town is selected with it. */
export function selectArea(state: SelectionState, world: SpaceWorld, areaId: string): SelectionState {
  const area = world.areas.find((candidate) => candidate.id === areaId);
  if (!area) return state;
  return { ...state, townId: area.townId, areaId: area.id, focusedCardId: null };
}

/** Clear browser, district and card focus (search stays). */
export function clearSelection(state: SelectionState): SelectionState {
  return { ...state, townId: null, areaId: null, focusedCardId: null };
}

/** Fit / 0 / Home / Unselect: everything cleared, search included. */
export function selectAll(state: SelectionState): SelectionState {
  return { ...clearSelection(state), query: "" };
}

/** Focus a card; when `withTown`, its browser becomes the selection too. */
export function focusCard(state: SelectionState, card: SpaceCard, withTown = false): SelectionState {
  return { ...state, focusedCardId: card.id, ...(withTown ? { townId: card.townId } : {}) };
}

/** The next card for Tab / the stepper, or null when there is none. */
export function stepTarget(cards: readonly SpaceCard[], focusedCardId: string | null, dir: 1 | -1): SpaceCard | null {
  if (!cards.length) return null;
  const current = focusedCardId ? cards.findIndex((card) => card.id === focusedCardId) : -1;
  const next = current < 0 ? (dir > 0 ? 0 : cards.length - 1) : (current + dir + cards.length) % cards.length;
  return cards[next];
}

/** The browser-number hotkeys 1–9 count browsers only, in town order. */
export function hotkeyTown(world: SpaceWorld, index: number): string | null {
  return world.towns.filter((town) => Boolean(town.browser))[index]?.id ?? null;
}

/**
 * Keep the selection valid when the world changes: a browser that disconnects or a
 * district that closes is dropped. `reframe` says the camera should show everything
 * again (the selected browser itself went away).
 */
export function reconcile(state: SelectionState, world: SpaceWorld): { state: SelectionState; reframe: boolean } {
  if (state.townId && !world.towns.some((town) => town.id === state.townId)) {
    return { state: { ...state, townId: null, areaId: null }, reframe: true };
  }
  if (state.areaId && !world.areas.some((area) => area.id === state.areaId)) {
    return { state: { ...state, areaId: null }, reframe: false };
  }
  return { state, reframe: false };
}

export type SpaceIntent = { search?: string | null; browserId?: string | null; playlistId?: string | null };

export type IntentResult = {
  state: SelectionState;
  /** Fly to this card. */
  focus: SpaceCard | null;
  /** Select and circle this town or district id. */
  orbit: string | null;
};

/** Arriving from another Sky section: search, a browser, or a playlist. */
export function applyIntent(state: SelectionState, world: SpaceWorld, intent: SpaceIntent): IntentResult {
  let next = state;
  let focus: SpaceCard | null = null;
  let orbit: string | null = null;
  const search = intent.search?.trim();
  if (search) {
    next = { ...next, query: search };
    focus = world.cards.find((card) => matchesCard(card, search)) ?? null;
    if (focus) next = focusCard(next, focus, true);
  }
  for (const id of [
    intent.browserId ? `browser:${intent.browserId}` : null,
    intent.playlistId ? `playlist:${intent.playlistId}` : null,
  ]) {
    if (!id) continue;
    if (world.towns.some((town) => town.id === id)) {
      next = selectTown(next, id);
      orbit = id;
    } else if (world.areas.some((area) => area.id === id)) {
      next = selectArea(next, world, id);
      orbit = id;
    }
  }
  return { state: next, focus, orbit };
}
