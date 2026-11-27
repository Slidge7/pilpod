import { describe, expect, it } from "vitest";
import { buildSpaceWorld } from "../../lib/layout";
import { browser, tab } from "../../testing/world";
import { sameIds, sameScene } from "../world/sameScene";

const world = (tabs = [tab(1), tab(2), tab(3)]) => buildSpaceWorld([browser("chrome", tabs)], [], []);

describe("sameScene", () => {
  it("ignores what only the card's DOM shows (title, url)", () => {
    const next = world([tab(1), { ...tab(2), title: "Renamed", url: "https://example.org/" }, tab(3)]);
    expect(sameScene(world(), next, null)).toBe(true);
  });

  it("sees a card that starts playing", () => {
    expect(sameScene(world(), world([tab(1), tab(2, 1, true), tab(3)]), null)).toBe(false);
  });

  it("sees cards added, removed or moved", () => {
    expect(sameScene(world(), world([tab(1), tab(2)]), null)).toBe(false);
    expect(sameScene(world(), world([tab(1), tab(2), tab(3), tab(4)]), null)).toBe(false);
    const moved = world();
    moved.cards[1] = { ...moved.cards[1], y: moved.cards[1].y + 40 };
    expect(sameScene(world(), moved, null)).toBe(false);
  });

  it("sees an island that changed size", () => {
    const grown = world();
    grown.towns[0] = { ...grown.towns[0], w: grown.towns[0].w + 1 };
    expect(sameScene(world(), grown, null)).toBe(false);
  });
});

describe("sameIds", () => {
  it("compares members, with null for no search", () => {
    expect(sameIds(null, null)).toBe(true);
    expect(sameIds(new Set(["a"]), null)).toBe(false);
    expect(sameIds(new Set(["a", "b"]), new Set(["b", "a"]))).toBe(true);
    expect(sameIds(new Set(["a"]), new Set(["b"]))).toBe(false);
  });
});
