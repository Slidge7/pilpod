import { describe, expect, it } from "vitest";
import { placeCards } from "../render/domPlacer";
import type { ProjectedCard } from "../../lib/renderer";
import type { SpaceCard } from "../../lib/layout";

/** A card node that counts style, class and hidden writes. */
function countingNode() {
  const writes = { style: 0, classes: 0, hidden: 0 };
  const style = new Proxy({} as Record<string, string>, {
    set: (target, prop, value) => {
      writes.style++;
      target[prop as string] = value;
      return true;
    },
  });
  let hidden = true;
  const node = {
    style,
    classList: { toggle: () => writes.classes++ },
    get hidden() {
      return hidden;
    },
    set hidden(value: boolean) {
      writes.hidden++;
      hidden = value;
    },
  } as unknown as HTMLElement;
  return { node, writes };
}

const item = (x: number): ProjectedCard => ({
  card: { id: "c1" } as SpaceCard,
  p: { x, y: 200, scale: 0.5, depth: 900, visible: true },
  scale: 0.5,
  inView: true,
  near: true,
  full: true,
  far: false,
  matched: true,
  dimmed: false,
  playing: false,
  glow: 0,
  tilt: 0,
  prio: 0,
});

describe("placeCards", () => {
  it("writes a card's style once, and again only when something changed", () => {
    const { node, writes } = countingNode();
    const nodes = new Map([["c1", node]]);
    const state = { focusedCardId: null, liftingCardId: null };
    placeCards(nodes, [item(100)], state);
    const first = { ...writes };
    expect(first.style).toBe(3); // opacity, transform, z-index
    expect(node.hidden).toBe(false);

    for (let i = 0; i < 5; i++) placeCards(nodes, [item(100)], state);
    expect(writes).toEqual(first);

    placeCards(nodes, [item(140)], state);
    expect(writes.style).toBe(first.style + 1); // only the transform

    placeCards(nodes, [], state);
    expect(node.hidden).toBe(true);
  });
});
