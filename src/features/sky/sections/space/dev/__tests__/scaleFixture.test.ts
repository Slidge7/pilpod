import { describe, expect, it } from "vitest";
import { buildSpaceWorld } from "../../lib/layout";
import { scaleFixtureBrowsers } from "../scaleFixture";

describe("Space scale fixture", () => {
  it.each([500, 1000])("builds a world with %i cards in windows of 25", (count) => {
    const browsers = scaleFixtureBrowsers(count);
    const world = buildSpaceWorld(browsers, [], []);
    expect(world.cards).toHaveLength(count);
    expect(browsers).toHaveLength(Math.ceil(count / 100));
    expect(world.areas.filter((area) => area.townId !== "playlists").every((area) => area.cardIds.length === 25)).toBe(
      true,
    );
    expect(new Set(world.cards.map((card) => card.id)).size).toBe(count);
  });

  it("is deterministic and plays nothing", () => {
    expect(scaleFixtureBrowsers(500)).toEqual(scaleFixtureBrowsers(500));
    expect(
      scaleFixtureBrowsers(500)
        .flatMap((b) => b.tabs)
        .some((t) => t.media),
    ).toBe(false);
  });
});
