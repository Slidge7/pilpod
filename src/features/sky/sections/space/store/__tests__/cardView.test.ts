import { describe, expect, it } from "vitest";
import { createCardViewStore, type CardViewState } from "../cardView";

const state = (overrides: Partial<CardViewState> = {}): CardViewState => ({
  isSaved: () => false,
  pendingKeys: new Set(),
  playerTabKey: null,
  actions: { focus: () => {}, togglePlay: () => {}, setMuted: () => {}, close: () => {} },
  playerActive: false,
  playerPlaylistId: null,
  currentItemId: null,
  playerIsPlaying: false,
  startingPlaylist: null,
  ...overrides,
});

describe("card view store", () => {
  it("notifies only when a field changed", () => {
    const base = state();
    const store = createCardViewStore(base);
    let calls = 0;
    store.subscribe(() => calls++);
    store.set({ ...base });
    expect(calls).toBe(0);
    store.set({ ...base, playerIsPlaying: true });
    expect(calls).toBe(1);
    expect(store.get().playerIsPlaying).toBe(true);
  });

  it("stops notifying after unsubscribe", () => {
    const store = createCardViewStore(state());
    let calls = 0;
    const off = store.subscribe(() => calls++);
    off();
    store.set(state({ currentItemId: "a" }));
    expect(calls).toBe(0);
  });
});
