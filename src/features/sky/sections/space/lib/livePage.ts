import type { SpaceCard } from "./layout";

/**
 * Which cards can open their page live in Space, and what to tell the user about
 * pages that will not work there (plans/SPACE_ENGINE.md §6.1, SPACE-57).
 *
 * Only tabs already open in a connected browser, and only web pages (owner decision
 * SPACE-48). The page opens in PilPod's own WebView2, not the user's browser: it has
 * no Widevine, so protected video does not play, and the browser's sign-ins do not
 * carry over.
 */

export type LiveTabCard = Extract<SpaceCard, { kind: "tab" }>;

export function canOpenLive(card: SpaceCard): card is LiveTabCard {
  return card.kind === "tab" && /^https?:\/\//i.test(card.tab.url);
}

/** Sites whose video or music is DRM-protected: it will not play in PilPod's webview. */
const PROTECTED_HOSTS = [
  "netflix.com",
  "primevideo.com",
  "disneyplus.com",
  "hulu.com",
  "max.com",
  "hbomax.com",
  "paramountplus.com",
  "peacocktv.com",
  "crunchyroll.com",
  "tv.apple.com",
  "music.apple.com",
  "open.spotify.com",
  "deezer.com",
  "tidal.com",
  "music.amazon.com",
  "canalplus.com",
  "dazn.com",
];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True when `host` is `domain` or one of its subdomains. */
function isHostOf(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** A warning to show while this page is live, or null when nothing is known to fail. */
export function livePageLimit(url: string): string | null {
  const host = hostOf(url);
  if (!host) return null;
  const amazonVideo = /(^|\.)amazon\.[a-z.]+$/.test(host) && /\/(gp\/video|prime-video)/.test(new URL(url).pathname);
  if (amazonVideo || PROTECTED_HOSTS.some((domain) => isHostOf(host, domain))) {
    return "This site's videos are protected and will not play here. Open it in your browser to watch.";
  }
  return null;
}

/** The page's site, for the live bar ("youtube.com"). */
export function livePageSite(url: string): string {
  const host = hostOf(url);
  return host ? host.replace(/^www\./, "") : url;
}
