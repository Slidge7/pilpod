import { describe, it, expect } from "vitest";
import {
  tabHasMedia,
  tabHasMediaControls,
  tabIsLinkIdentifiedMedia,
  collectActiveMediaTabs,
  seekBarPercent,
} from "../browserMedia";
import type { BrowserTab } from "../../../../types/media";

function tab(
  media: BrowserTab["media"],
  overrides: Partial<BrowserTab> = {},
): BrowserTab {
  return {
    tabId: 1,
    windowId: 1,
    url: "https://example.com",
    title: "Example",
    media,
    ...overrides,
  };
}

describe("tabHasMedia", () => {
  it("returns false when media is null", () => {
    expect(tabHasMedia(tab(null))).toBe(false);
  });

  it("returns true when playbackState is playing", () => {
    expect(tabHasMedia(tab({ playbackState: "playing" }))).toBe(true);
  });

  it("returns false when paused even with title and duration", () => {
    expect(
      tabHasMedia(
        tab({
          playbackState: "paused",
          title: "Song",
          duration: 300,
        }),
      ),
    ).toBe(false);
  });

  it("returns false when playbackState is empty with title", () => {
    expect(
      tabHasMedia(
        tab({
          playbackState: "",
          title: "Song",
        }),
      ),
    ).toBe(false);
  });

  it("returns true for uppercase PLAYING", () => {
    expect(tabHasMedia(tab({ playbackState: "PLAYING" }))).toBe(true);
  });
});

describe("tabIsLinkIdentifiedMedia", () => {
  it("returns true for allowlisted URLs without media snapshot", () => {
    expect(
      tabIsLinkIdentifiedMedia(
        tab(null, { url: "https://www.youtube.com/watch?v=abc" }),
      ),
    ).toBe(true);
  });

  it("returns true when mediaMatchRule is present", () => {
    expect(
      tabIsLinkIdentifiedMedia(
        tab({ playbackState: "none", mediaMatchRule: "youtube-watch" }),
      ),
    ).toBe(true);
  });

  it("returns false for non-allowlisted URLs without mediaMatchRule", () => {
    expect(tabIsLinkIdentifiedMedia(tab(null, { url: "https://example.com" }))).toBe(
      false,
    );
  });

  it("returns true for inactive sleeping allowlisted tab by URL only", () => {
    expect(
      tabIsLinkIdentifiedMedia(
        tab(null, {
          url: "https://open.spotify.com/track/abc",
          tabState: "sleeping",
          active: false,
        }),
      ),
    ).toBe(true);
  });
});

describe("tabHasMediaControls", () => {
  it("returns false without media snapshot", () => {
    expect(
      tabHasMediaControls(
        tab(null, { url: "https://www.youtube.com/watch?v=abc" }),
      ),
    ).toBe(false);
  });

  it("returns true when paused on allowlisted URL", () => {
    expect(
      tabHasMediaControls(
        tab(
          { playbackState: "paused", mediaMatchRule: "youtube-watch" },
          { url: "https://www.youtube.com/watch?v=abc" },
        ),
      ),
    ).toBe(true);
  });

  it("returns true for non-allowlisted URL when actually playing detected media", () => {
    expect(
      tabHasMediaControls(
        tab({ playbackState: "playing" }, { url: "https://example.com" }),
      ),
    ).toBe(true);
  });

  it("returns false for non-allowlisted URL with no active media", () => {
    expect(
      tabHasMediaControls(
        tab({ playbackState: "none" }, { url: "https://example.com" }),
      ),
    ).toBe(false);
  });
});

describe("collectActiveMediaTabs", () => {
  const browsers = [
    {
      id: "chrome-default",
      displayName: "Chrome",
      extensionConnected: true,
      tabs: [
        tab(
          { playbackState: "playing", mediaMatchRule: "youtube-watch" },
          { tabId: 1, url: "https://www.youtube.com/watch?v=a" },
        ),
        tab(
          { playbackState: "paused", mediaMatchRule: "youtube-watch" },
          { tabId: 2, url: "https://www.youtube.com/watch?v=b" },
        ),
        tab(null, { tabId: 3, url: "https://example.com" }),
      ],
    },
    {
      id: "firefox-default",
      displayName: "Firefox",
      extensionConnected: false,
      tabs: [
        tab(
          { playbackState: "playing", mediaMatchRule: "youtube-watch" },
          { tabId: 4, url: "https://www.youtube.com/watch?v=c" },
        ),
      ],
    },
  ];

  it("collects playing and paused media tabs from connected browsers only", () => {
    const matches = collectActiveMediaTabs(browsers);
    expect(matches).toHaveLength(2);
    expect(matches.map((m) => m.tab.tabId)).toEqual([1, 2]);
    expect(matches[0]?.browserId).toBe("chrome-default");
  });

  it("sorts playing tabs before paused tabs", () => {
    const matches = collectActiveMediaTabs([
      {
        id: "b1",
        displayName: "Browser",
        extensionConnected: true,
        tabs: [
          tab(
            { playbackState: "paused", mediaMatchRule: "youtube-watch" },
            { tabId: 10, title: "B" },
          ),
          tab(
            { playbackState: "playing", mediaMatchRule: "youtube-watch" },
            { tabId: 11, title: "A" },
          ),
        ],
      },
    ]);
    expect(matches.map((m) => m.tab.tabId)).toEqual([11, 10]);
  });
});

describe("seekBarPercent", () => {
  it("is 0 without a usable duration or time", () => {
    expect(seekBarPercent(10, 0)).toBe(0);
    expect(seekBarPercent(10, -5)).toBe(0);
    expect(seekBarPercent(10, NaN)).toBe(0);
    expect(seekBarPercent(10, Infinity)).toBe(0);
    expect(seekBarPercent(NaN, 100)).toBe(0);
  });

  it("returns the raw ratio when exact", () => {
    expect(seekBarPercent(10.3, 200, true)).toBeCloseTo(5.15, 10);
    expect(seekBarPercent(0.1, 30, true)).toBeCloseTo((0.1 / 30) * 100, 10);
  });

  it("clamps to 0–100 and reaches 100 at the end", () => {
    expect(seekBarPercent(-4, 200)).toBe(0);
    expect(seekBarPercent(200, 200)).toBe(100);
    expect(seekBarPercent(250, 200)).toBe(100);
    expect(seekBarPercent(250, 200, true)).toBe(100);
  });

  it("holds still within one step and moves across steps", () => {
    // 200 s over ~320 px → one step is 0.625 s.
    expect(seekBarPercent(10.0, 200)).toBe(seekBarPercent(10.3, 200));
    expect(seekBarPercent(11.0, 200)).toBeGreaterThan(seekBarPercent(10.0, 200));
  });

  it("uses a 0.25 s step for short clips and a 5 s step for long videos", () => {
    expect(seekBarPercent(1.2, 30)).toBeCloseTo((1.0 / 30) * 100, 10);
    expect(seekBarPercent(1.26, 30)).toBeCloseTo((1.25 / 30) * 100, 10);
    const long = 3 * 3600;
    expect(seekBarPercent(104.9, long)).toBeCloseTo((100 / long) * 100, 10);
    expect(seekBarPercent(105, long)).toBeCloseTo((105 / long) * 100, 10);
  });

  it("never lags the exact position by more than one step, and never leads it", () => {
    for (const duration of [12, 30, 200, 1800, 10800]) {
      const step = Math.min(5, Math.max(0.25, duration / 320));
      let prev = -1;
      for (let t = 0; t <= duration; t += duration / 997) {
        const snapped = seekBarPercent(t, duration);
        const exact = seekBarPercent(t, duration, true);
        expect(snapped).toBeGreaterThanOrEqual(prev);
        expect(snapped).toBeLessThanOrEqual(exact + 1e-9);
        expect(exact - snapped).toBeLessThanOrEqual((step / duration) * 100 + 1e-9);
        prev = snapped;
      }
    }
  });
});
