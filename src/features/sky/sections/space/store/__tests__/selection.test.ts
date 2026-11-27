import { describe, expect, it, vi } from "vitest";
import { isCardPlaying } from "../../lib/playing";
import { browser, tab, testWorld } from "../../testing/world";
import { buildSpaceWorld } from "../../lib/layout";
import {
  EMPTY_SELECTION,
  applyIntent,
  clearSelection,
  createSelectionStore,
  focusCard,
  hotkeyTown,
  matchingIds,
  navigableCards,
  reconcile,
  selectAll,
  selectArea,
  selectTown,
  stepTarget,
  toggleTown,
  type SelectionState,
} from "../selection";

const world = testWorld();
const card = (id: string) => world.cards.find((c) => c.id === id)!;
const state = (changes: Partial<SelectionState> = {}): SelectionState => ({ ...EMPTY_SELECTION, ...changes });

describe("Space selection: select and unselect", () => {
  it("selects a browser and clears district and card focus", () => {
    expect(selectTown(state({ areaId: "window:brave:1", focusedCardId: "tab:brave:1" }), "browser:chrome")).toEqual(
      state({ townId: "browser:chrome" }),
    );
  });

  it("toggles: the selected browser clicked again is unselected", () => {
    const first = toggleTown(state(), "browser:brave");
    expect(first).toEqual({ state: state({ townId: "browser:brave" }), selected: true });
    expect(toggleTown(first.state, "browser:brave")).toEqual({ state: state(), selected: false });
  });

  it("toggling the town of a selected district selects the town instead", () => {
    const inArea = selectArea(state(), world, "window:brave:2");
    expect(inArea).toEqual(state({ townId: "browser:brave", areaId: "window:brave:2" }));
    expect(toggleTown(inArea, "browser:brave")).toEqual({ state: state({ townId: "browser:brave" }), selected: true });
  });

  it("ignores an unknown district", () => {
    const before = state({ townId: "browser:chrome" });
    expect(selectArea(before, world, "window:nope")).toBe(before);
  });

  it("clearSelection keeps the search; selectAll clears it too", () => {
    const busy = state({ townId: "browser:brave", areaId: "window:brave:1", focusedCardId: "tab:brave:1", query: "x" });
    expect(clearSelection(busy)).toEqual(state({ query: "x" }));
    expect(selectAll(busy)).toEqual(state());
  });

  it("focusing a card can select its browser", () => {
    expect(focusCard(state(), card("tab:chrome:11"))).toEqual(state({ focusedCardId: "tab:chrome:11" }));
    expect(focusCard(state(), card("tab:chrome:11"), true)).toEqual(
      state({ focusedCardId: "tab:chrome:11", townId: "browser:chrome" }),
    );
  });
});

describe("Space selection: stepping and search", () => {
  it("steps forward from nothing to the first card, backward to the last, and wraps", () => {
    const cards = navigableCards(world, state({ townId: "browser:brave" }), null);
    expect(cards.map((c) => c.id)).toEqual(["tab:brave:1", "tab:brave:2", "tab:brave:3"]);
    expect(stepTarget(cards, null, 1)?.id).toBe("tab:brave:1");
    expect(stepTarget(cards, null, -1)?.id).toBe("tab:brave:3");
    expect(stepTarget(cards, "tab:brave:3", 1)?.id).toBe("tab:brave:1");
    expect(stepTarget(cards, "tab:brave:1", -1)?.id).toBe("tab:brave:3");
    expect(stepTarget([], null, 1)).toBeNull();
  });

  it("search narrows the stepping set across all browsers", () => {
    const matching = matchingIds(world, "Tab 1");
    expect(matching).toEqual(new Set(["tab:brave:1", "tab:chrome:10", "tab:chrome:11"]));
    expect(navigableCards(world, state(), matching).map((c) => c.id)).toEqual([...matching!]);
    expect(navigableCards(world, state({ townId: "browser:chrome" }), matching).map((c) => c.id)).toEqual([
      "tab:chrome:10",
      "tab:chrome:11",
    ]);
    expect(matchingIds(world, "   ")).toBeNull();
  });

  it("hotkeys 1-9 count browsers only", () => {
    expect(hotkeyTown(world, 0)).toBe("browser:brave");
    expect(hotkeyTown(world, 1)).toBe("browser:chrome");
    expect(hotkeyTown(world, 2)).toBeNull();
  });
});

describe("Space selection: the world changing underneath", () => {
  it("drops a browser that disappears and asks to show everything again", () => {
    const onlyChrome = buildSpaceWorld([browser("chrome", [tab(10, 7)])], [], [], {});
    expect(reconcile(state({ townId: "browser:brave", areaId: "window:brave:1" }), onlyChrome)).toEqual({
      state: state(),
      reframe: true,
    });
  });

  it("drops a closed district but keeps its browser", () => {
    const oneWindow = buildSpaceWorld([browser("brave", [tab(1, 1)])], [], [], {});
    expect(reconcile(state({ townId: "browser:brave", areaId: "window:brave:2" }), oneWindow)).toEqual({
      state: state({ townId: "browser:brave" }),
      reframe: false,
    });
  });

  it("leaves a valid selection as it is", () => {
    const before = state({ townId: "browser:brave", areaId: "window:brave:2" });
    expect(reconcile(before, world).state).toBe(before);
  });
});

describe("Space selection: intents from other Sky sections", () => {
  it("search fills the box, selects the first match's browser and focuses it", () => {
    const result = applyIntent(state(), world, { search: " Tab 3 " });
    expect(result.state).toEqual(state({ query: "Tab 3", townId: "browser:brave", focusedCardId: "tab:brave:3" }));
    expect(result.focus?.id).toBe("tab:brave:3");
  });

  it("browserId selects and circles that browser", () => {
    expect(applyIntent(state(), world, { browserId: "chrome" })).toEqual({
      state: state({ townId: "browser:chrome" }),
      focus: null,
      orbit: "browser:chrome",
    });
  });

  it("playlistId selects and circles that playlist district", () => {
    expect(applyIntent(state(), world, { playlistId: "mix" }).state).toEqual(
      state({ townId: "playlists", areaId: "playlist:mix" }),
    );
  });

  it("unknown ids change nothing", () => {
    expect(applyIntent(state(), world, { browserId: "nope", playlistId: "nope" })).toEqual({
      state: state(),
      focus: null,
      orbit: null,
    });
  });
});

describe("Space selection store", () => {
  it("notifies only on a real change", () => {
    const store = createSelectionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set(state());
    store.set(state({ orbiting: true }));
    store.set(state({ orbiting: true }));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("isCardPlaying", () => {
  it("is true for a playing tab or the player's current track only", () => {
    expect(isCardPlaying(card("tab:brave:2"), null)).toBe(true);
    expect(isCardPlaying(card("tab:brave:1"), null)).toBe(false);
    expect(isCardPlaying(card("track:mix:a"), "mix:a")).toBe(true);
    expect(isCardPlaying(card("track:mix:b"), "mix:a")).toBe(false);
  });
});
