import { describe, expect, it } from "vitest";
import { buildSpaceWorld } from "../layout";
import { createCardReuser } from "../reuseCards";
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
