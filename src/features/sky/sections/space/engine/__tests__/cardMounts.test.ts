import { describe, expect, it } from "vitest";
import { CardMounts, MOUNT_BUDGET, PUBLISH_MS, RETAIN_MS, type MountCandidate } from "../render/cardMounts";

const ids = (from: number, to: number, full: boolean): MountCandidate[] =>
  Array.from({ length: to - from }, (_, i) => ({ id: `c${from + i}`, full }));

describe("CardMounts", () => {
  it("mounts the full cards at once and never more than the budget", () => {
    const mounts = new CardMounts();
    let renders = 0;
    mounts.subscribe(() => renders++);
    const candidates = [...ids(0, 240, true), ...ids(240, MOUNT_BUDGET + 500, false)];
    expect(mounts.update(candidates, candidates.length, 0)).toBe(true);
    expect(renders).toBe(1);
    expect(mounts.get().size).toBe(MOUNT_BUDGET);
    for (let i = 0; i < 240; i++) expect(mounts.get().has(`c${i}`)).toBe(true);
  });

  it("does not render again when nothing changed", () => {
    const mounts = new CardMounts();
    const candidates = ids(0, 10, true);
    mounts.update(candidates, 10, 0);
    expect(mounts.update(candidates, 10, 1000)).toBe(false);
  });

  it("publishes edge changes at most every PUBLISH_MS, but a missing full card at once", () => {
    const mounts = new CardMounts();
    mounts.update(ids(0, 10, true), 10, 0);
    // Only a pre-mount change: waits.
    expect(mounts.update([...ids(0, 10, true), ...ids(10, 11, false)], 11, PUBLISH_MS / 2)).toBe(false);
    expect(mounts.update([...ids(0, 10, true), ...ids(10, 11, false)], 11, PUBLISH_MS)).toBe(true);
    // A new full card: right away.
    expect(mounts.update(ids(0, 12, true), 12, PUBLISH_MS + 1)).toBe(true);
    expect(mounts.get().has("c11")).toBe(true);
  });

  it("keeps a card that left the view for a moment, then lets it go", () => {
    const mounts = new CardMounts();
    mounts.update(ids(0, 3, true), 3, 0);
    mounts.update(ids(1, 3, true), 2, 500);
    expect(mounts.get().has("c0")).toBe(true);
    mounts.update(ids(1, 3, true), 2, RETAIN_MS + 1);
    expect(mounts.get().has("c0")).toBe(false);
  });

  it("marks a change urgent only when a card shown in full has no node yet", () => {
    const mounts = new CardMounts();
    mounts.update([{ id: "a", full: true }], 1, 0);
    expect(mounts.urgent()).toBe(true);
    mounts.update(
      [
        { id: "a", full: true },
        { id: "b", full: false },
      ],
      2,
      1000,
    );
    expect(mounts.get().has("b")).toBe(true);
    expect(mounts.urgent()).toBe(false);
    mounts.clear();
    expect(mounts.urgent()).toBe(true);
  });

  it("keeps pre-mounted cards before mounting new ones when the budget is tight", () => {
    const mounts = new CardMounts();
    const full = ids(0, 240, true);
    const first = ids(240, MOUNT_BUDGET, false);
    mounts.update([...full, ...first], 240 + first.length, 0);
    // Other cards near the view now rank ahead of the mounted ones: nothing swaps.
    const others = ids(5000, 5100, false);
    const reordered = [...full, ...others, ...first];
    expect(mounts.update(reordered, reordered.length, 1000)).toBe(false);
    for (const { id } of first) expect(mounts.get().has(id)).toBe(true);
  });

  it("over budget, drops the cards not wanted for the longest", () => {
    const mounts = new CardMounts();
    const old = ids(0, MOUNT_BUDGET, true);
    mounts.update(old, old.length, 0);
    // The first half is wanted again later; then a new view needs ten cards.
    const half = old.slice(0, MOUNT_BUDGET / 2);
    mounts.update(half, half.length, 1000);
    const fresh = ids(9000, 9010, true);
    mounts.update(fresh, fresh.length, 2000);
    expect(mounts.get().size).toBe(MOUNT_BUDGET);
    for (const { id } of fresh) expect(mounts.get().has(id)).toBe(true);
    for (const { id } of half) expect(mounts.get().has(id)).toBe(true);
    expect(mounts.get().has(`c${MOUNT_BUDGET - 1}`)).toBe(false);
  });
});
