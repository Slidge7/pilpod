import { describe, expect, it } from "vitest";
import type { SpaceCard } from "../layout";
import { canOpenLive, livePageLimit, livePageSite } from "../livePage";

const tabCard = (url: string) => ({ kind: "tab", tab: { url } }) as unknown as SpaceCard;

describe("live pages", () => {
  it("only web tabs open live", () => {
    expect(canOpenLive(tabCard("https://www.youtube.com/watch?v=1"))).toBe(true);
    expect(canOpenLive(tabCard("http://localhost:3000/"))).toBe(true);
    expect(canOpenLive(tabCard("chrome://settings"))).toBe(false);
    expect(canOpenLive(tabCard("file:///C:/a.pdf"))).toBe(false);
    expect(canOpenLive(tabCard(""))).toBe(false);
    expect(canOpenLive({ kind: "track" } as unknown as SpaceCard)).toBe(false);
  });

  it("warns about protected video sites, subdomains included, and nothing else", () => {
    expect(livePageLimit("https://www.netflix.com/watch/1")).toMatch(/protected/);
    expect(livePageLimit("https://open.spotify.com/track/1")).toMatch(/protected/);
    expect(livePageLimit("https://www.amazon.com/gp/video/detail/1")).toMatch(/protected/);
    expect(livePageLimit("https://www.amazon.com/dp/B000")).toBeNull();
    expect(livePageLimit("https://www.youtube.com/watch?v=1")).toBeNull();
    expect(livePageLimit("https://notnetflix.com/")).toBeNull();
    expect(livePageLimit("not a url")).toBeNull();
  });

  it("shows the site without www", () => {
    expect(livePageSite("https://www.youtube.com/watch?v=1")).toBe("youtube.com");
    expect(livePageSite("https://music.youtube.com/")).toBe("music.youtube.com");
  });
});
