import type { TabCardActions } from "../../../ui/tab-card";

/**
 * What the mounted cards show besides their own tab or track: saved and pending state,
 * the playlist player. Kept in one small store instead of in `renderCard`'s closure, so
 * `renderCard` never changes and a player change (play, pause, next track) re-renders
 * only the cards whose own values changed. Before (P3, dev build, 500 test cards): one
 * click that changed the player re-rendered every mounted card, ~2,200 slot renders and a
 * 181 ms click handler.
 */
export type CardViewState = {
  isSaved: (url: string) => boolean;
  pendingKeys: ReadonlySet<string>;
  playerTabKey: string | null;
  actions: TabCardActions;
  playerActive: boolean;
  playerPlaylistId: string | null;
  currentItemId: string | null;
  playerIsPlaying: boolean;
  startingPlaylist: string | null;
};

export type CardViewStore = {
  get: () => CardViewState;
  /** Replaces the state; listeners run only when a field changed. */
  set: (next: CardViewState) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createCardViewStore(initial: CardViewState): CardViewStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      if (sameState(state, next)) return;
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

function sameState(a: CardViewState, b: CardViewState): boolean {
  return (
    a.isSaved === b.isSaved &&
    a.pendingKeys === b.pendingKeys &&
    a.playerTabKey === b.playerTabKey &&
    a.actions === b.actions &&
    a.playerActive === b.playerActive &&
    a.playerPlaylistId === b.playerPlaylistId &&
    a.currentItemId === b.currentItemId &&
    a.playerIsPlaying === b.playerIsPlaying &&
    a.startingPlaylist === b.startingPlaylist
  );
}
