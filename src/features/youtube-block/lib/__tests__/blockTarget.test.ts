import { describe, expect, it } from "vitest";
import type { BrowserTab } from "../../../../types/media";
import { blockTargetOf } from "../blockTarget";
import { DURATIONS, durationPhrase } from "../durations";

const ID = "dQw4w9WgXcQ";
const CH = "UCuAXFkgsw1L7xaCfnd5JJOw";

const tab = (media: BrowserTab["media"], url = `https://www.youtube.com/watch?v=${ID}`) => ({
  url,
  title: "Song - YouTube",
  media,
});

describe("blockTargetOf", () => {
  it("is null for anything that is not a YouTube video", () => {
    expect(blockTargetOf(tab(null, "https://www.youtube.com/"))).toBeNull();
    expect(blockTargetOf(tab(null, "https://example.com/watch?v=" + ID))).toBeNull();
  });

  it("offers the channel reported for this very video", () => {
    const t = blockTargetOf(
      tab({ playbackState: "playing", title: " Song ", videoId: ID, channelId: CH, channelName: "Rick" }),
    );
    expect(t).toEqual({
      url: `https://www.youtube.com/watch?v=${ID}`,
      videoId: ID,
      title: "Song",
      channel: { id: CH, name: "Rick" },
    });
  });

  it("does not offer a channel that belongs to the previous video", () => {
    const t = blockTargetOf(
      tab({ playbackState: "playing", title: "Old", videoId: "AAAAAAAAAAA", channelId: CH, channelName: "Rick" }),
    );
    expect(t?.channel).toBeNull();
    expect(t?.videoId).toBe(ID);
  });

  it("does not offer a channel without a valid id, and names it when unnamed", () => {
    expect(blockTargetOf(tab({ playbackState: "playing", videoId: ID, channelId: "@rick" }))?.channel).toBeNull();
    expect(blockTargetOf(tab({ playbackState: "playing", videoId: ID }))?.channel).toBeNull();
    expect(blockTargetOf(tab({ playbackState: "playing", videoId: ID, channelId: CH }))?.channel).toEqual({
      id: CH,
      name: "this channel",
    });
  });

  it("falls back to the tab title", () => {
    expect(blockTargetOf(tab(null))?.title).toBe("Song - YouTube");
  });
});

describe("durations", () => {
  it("match the Rust wire values, shortest first", () => {
    expect(DURATIONS.map((d) => d.value)).toEqual(["1h", "3h", "12h", "1d", "1w", "forever"]);
  });

  it("read naturally after a verb", () => {
    expect(durationPhrase("3h")).toBe("for 3 hours");
    expect(durationPhrase("1w")).toBe("for 1 week");
    expect(durationPhrase("forever")).toBe("forever");
  });
});
