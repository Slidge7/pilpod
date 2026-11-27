import { describe, expect, it } from "vitest";
import { buildSpaceWorld, type SpaceCard } from "../../lib/layout";
import { browser, media, playlist, tab } from "../../testing/world";
import { AT_REST } from "../motion/cardMotion";
import { MOTION_RULES, STATE_PRECEDENCE, cardState, motionTarget, type RuleContext } from "../motion/rules";

const pausedTab = { ...tab(4, 1), media: { title: "Song 4", playbackState: "paused", currentTime: 12 } };
const pausedAtStart = { ...tab(5, 1), media: { title: "Song 5", playbackState: "paused", currentTime: 0 } };
const activeTab = { ...tab(6, 1), active: true };

const world = buildSpaceWorld(
  [
    browser("brave", [tab(1, 1), tab(2, 1, true), tab(3, 2), pausedTab, pausedAtStart, activeTab]),
    browser("chrome", [tab(10, 7)]),
  ],
  [playlist("mix", ["a", "b"])],
  [media("a"), media("b")],
);
const byTab = (tabId: number) =>
  world.cards.find((c): c is Extract<SpaceCard, { kind: "tab" }> => c.kind === "tab" && c.tab.tabId === tabId)!;
const track = (itemId: string) => world.cards.find((c) => c.kind === "track" && c.item.id === itemId)!;

const none: RuleContext = {
  focusedCardId: null,
  selectedTownId: null,
  matching: null,
  playingTrackKey: null,
  pausedTrackKey: null,
};

describe("card motion rules", () => {
  it("every state has a target and a place in the precedence", () => {
    expect(Object.keys(MOTION_RULES).sort()).toEqual([...STATE_PRECEDENCE].sort());
    expect(MOTION_RULES.idle).toEqual(AT_REST);
  });

  it("heights follow the owner's order: focused > playing > paused > active tab > idle > dimmed", () => {
    const order = ["focused", "playing", "paused", "activeTab", "idle", "dimmed"] as const;
    for (let i = 1; i < order.length; i++) {
      expect(MOTION_RULES[order[i - 1]].lift).toBeGreaterThan(MOTION_RULES[order[i]].lift);
    }
  });

  it("classifies each state", () => {
    expect(cardState(byTab(1), none)).toBe("idle");
    expect(cardState(byTab(2), none)).toBe("playing");
    expect(cardState(byTab(4), none)).toBe("paused");
    // Paused at 0 s has no progress: not "paused", just idle.
    expect(cardState(byTab(5), none)).toBe("idle");
    expect(cardState(byTab(6), none)).toBe("activeTab");
    expect(cardState(byTab(1), { ...none, focusedCardId: byTab(1).id })).toBe("focused");
    // Another browser selected, or a search miss: dimmed.
    expect(cardState(byTab(1), { ...none, selectedTownId: byTab(10).townId })).toBe("dimmed");
    expect(cardState(byTab(1), { ...none, matching: new Set([byTab(10).id]) })).toBe("dimmed");
    expect(cardState(byTab(1), { ...none, matching: new Set([byTab(1).id]) })).toBe("idle");
  });

  it("playlist tracks: playing and paused follow the player", () => {
    const a = track("a");
    expect(cardState(a, { ...none, playingTrackKey: "mix:a" })).toBe("playing");
    expect(cardState(a, { ...none, pausedTrackKey: "mix:a" })).toBe("paused");
    expect(cardState(track("b"), { ...none, playingTrackKey: "mix:a" })).toBe("idle");
  });

  it("precedence: focus beats dimmed; dimmed beats playing", () => {
    const playing = byTab(2);
    const otherBrowser = { ...none, selectedTownId: byTab(10).townId };
    expect(cardState(playing, otherBrowser)).toBe("dimmed");
    expect(cardState(playing, { ...otherBrowser, focusedCardId: playing.id })).toBe("focused");
    expect(motionTarget(playing, none)).toBe(MOTION_RULES.playing);
  });
});
