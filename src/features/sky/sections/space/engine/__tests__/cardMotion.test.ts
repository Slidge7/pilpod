import { describe, expect, it } from "vitest";
import { AT_REST, CardMotion } from "../motion/cardMotion";

const lifted = { lift: 60, scale: 1.1, glow: 1, tilt: 4 };

function settle(m: CardMotion, dt = 1 / 60, maxFrames = 600): number {
  let frames = 0;
  while (m.step(dt)) {
    frames++;
    if (frames > maxFrames) throw new Error("never settled");
  }
  return frames;
}

describe("CardMotion", () => {
  it("cards at rest have no entry and cost no step", () => {
    const m = new CardMotion();
    expect(m.get("a")).toBeNull();
    expect(m.setTarget("a", AT_REST)).toBe(false);
    expect(m.moving).toBe(false);
    expect(m.step(1 / 60)).toBe(false);
  });

  it("eases toward the target without overshoot, then settles exactly", () => {
    const m = new CardMotion();
    expect(m.setTarget("a", lifted)).toBe(true);
    const seen: number[] = [];
    while (m.step(1 / 60)) seen.push(m.get("a")!.lift);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(Math.max(...seen)).toBeLessThanOrEqual(60);
    expect(m.get("a")).toEqual(lifted);
    expect(m.moving).toBe(false);
    // Settled: no more change, so the engine asks for no more frames.
    expect(m.step(1 / 60)).toBe(false);
    // About a second at 60 fps.
    expect(seen.length).toBeLessThan(66);
  });

  it("the same target again starts nothing", () => {
    const m = new CardMotion();
    m.setTarget("a", lifted);
    settle(m);
    expect(m.setTarget("a", { ...lifted })).toBe(false);
    expect(m.moving).toBe(false);
  });

  it("back to rest drops the card once it gets there", () => {
    const m = new CardMotion();
    m.setTarget("a", lifted);
    settle(m);
    expect(m.setTarget("a", AT_REST)).toBe(true);
    settle(m);
    expect(m.get("a")).toBeNull();
  });

  it("a new target mid-way continues from where the card is", () => {
    const m = new CardMotion();
    m.setTarget("a", lifted);
    for (let i = 0; i < 5; i++) m.step(1 / 60);
    const mid = m.get("a")!.lift;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(60);
    m.setTarget("a", { ...lifted, lift: 0 });
    m.step(1 / 60);
    expect(m.get("a")!.lift).toBeLessThan(mid);
  });

  it("instant (reduced motion) jumps to the target in one step", () => {
    const m = new CardMotion();
    m.setTarget("a", lifted);
    expect(m.step(1 / 60, true)).toBe(true);
    expect(m.get("a")).toEqual(lifted);
    expect(m.step(1 / 60, true)).toBe(false);
  });

  it("forgets cards that left the world", () => {
    const m = new CardMotion();
    m.setTarget("a", lifted);
    m.setTarget("b", lifted);
    m.retain((id) => id === "b");
    expect(m.get("a")).toBeNull();
    expect(m.moving).toBe(true);
    settle(m);
    expect(m.moving).toBe(false);
  });
});
