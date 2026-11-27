import { describe, expect, it, vi } from "vitest";
import { buildSpaceWorld } from "../layout";
import { createCardReuser, createWorldCache } from "../reuseCards";
import { scaleFixtureBrowsers } from "../../dev/scaleFixture";
import { browser, tab } from "../../testing/world";

describe("reusing unchanged cards across world rebuilds", () => {
  it("keeps every card object when the browser stream sends the same tabs again", () => {
    const reuse = createCardReuser();
    const first = reuse(buildSpaceWorld(scaleFixtureBrowsers(500), [], []));
    const second = reuse(buildSpaceWorld(scaleFixtureBrowsers(500), [], []));
    expect(second.cards).toHaveLength(500);
    expect(second.cards.every((card, i) => card === first.cards[i])).toBe(true);
  });

  it("replaces only the card whose tab changed, moved or started playing", () => {
    const reuse = createCardReuser();
    const tabs = [tab(1, 1), tab(2, 1), tab(3, 1)];
    const first = reuse(buildSpaceWorld([browser("brave", tabs)], [], []));
    const renamed = [tabs[0], { ...tabs[1], title: "New title" }, { ...tabs[2] }];
    const second = reuse(buildSpaceWorld([browser("brave", renamed)], [], []));
    expect(second.cards[0]).toBe(first.cards[0]);
    expect(second.cards[1]).not.toBe(first.cards[1]);
    expect(second.cards[2]).toBe(first.cards[2]);

    const moved = reuse(
      buildSpaceWorld([browser("brave", renamed)], [], [], { [second.cards[0].id]: { x: 540, z: 330 } }),
    );
    expect(moved.cards[0]).not.toBe(second.cards[0]);
    expect(moved.cards[0].x).not.toBe(second.cards[0].x);

    const playing = [{ ...renamed[0], media: { playbackState: "playing" as const } }, renamed[1], renamed[2]];
    const third = reuse(
      buildSpaceWorld([browser("brave", playing)], [], [], { [second.cards[0].id]: { x: 540, z: 330 } }),
    );
    expect(third.cards[0]).not.toBe(moved.cards[0]);
    expect(third.cards[0].kind === "tab" && third.cards[0].tab.media?.playbackState).toBe("playing");
  });
});

describe("world cache skips buildSpaceWorld on progress-only updates (SPACE-107)", () => {
  it("reuses the exact world on sub-second ticks and patches only the playing card on whole-second ticks", () => {
    const buildSpy = vi.fn(buildSpaceWorld);
    const cached = createWorldCache(buildSpy);
    const playlists: [] = [];
    const media: [] = [];
    const positions = {};

    const makeTabs = (currentTime: number) => [
      { ...tab(1, 1), media: { playbackState: "playing" as const, duration: 180, currentTime } },
      tab(2, 1),
    ];

    const r1 = cached([browser("brave", makeTabs(10.1))], playlists, media, positions);
    expect(r1.rebuilt).toBe(true);
    expect(buildSpy).toHaveBeenCalledTimes(1);

    // Sub-second tick (10.1 -> 10.6): exact same world reference, zero buildSpaceWorld calls.
    const r2 = cached([browser("brave", makeTabs(10.6))], playlists, media, positions);
    expect(r2.rebuilt).toBe(false);
    expect(r2.world).toBe(r1.world);
    expect(buildSpy).toHaveBeenCalledTimes(1);

    // Whole-second tick (10.6 -> 11.2): patches only card 0 without running buildSpaceWorld.
    const r3 = cached([browser("brave", makeTabs(11.2))], playlists, media, positions);
    expect(r3.rebuilt).toBe(false);
    expect(buildSpy).toHaveBeenCalledTimes(1);
    expect(r3.world.cards[0]).not.toBe(r1.world.cards[0]);
    expect(r3.world.cards[1]).toBe(r1.world.cards[1]);
    expect(r3.world.cards[0].kind === "tab" && r3.world.cards[0].tab.media?.currentTime).toBe(11.2);

    // Structural change (new tab opened): runs buildSpaceWorld again.
    const r4 = cached([browser("brave", [...makeTabs(11.5), tab(3, 1)])], playlists, media, positions);
    expect(r4.rebuilt).toBe(true);
    expect(buildSpy).toHaveBeenCalledTimes(2);
    expect(r4.world.cards).toHaveLength(3);
  });
});
