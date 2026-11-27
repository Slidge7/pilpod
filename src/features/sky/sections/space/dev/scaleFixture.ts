import type { BrowserTab, DetectedBrowser } from "../../../../../types/media";
import { SPACE_DEV_TOOLS } from "./devTools";

/**
 * Test cards for measuring Space at scale (SPACE-28): fake browsers with
 * windows of tabs, added to the real ones. Chosen in the Space help panel ("?") and
 * kept across reloads. Only with Space's dev tools on (see devTools.ts).
 *
 * The tabs use a reserved `.invalid` domain and no favicon, so the cards load nothing
 * from the network and settle on their letter tile. None of them plays, so an idle
 * camera costs no frames.
 */

export const SCALE_FIXTURE_SIZES = [0, 500, 1000] as const;
export type ScaleFixtureSize = (typeof SCALE_FIXTURE_SIZES)[number];

const STORAGE_KEY = "pilpod-space-dev-fixture";
const TABS_PER_WINDOW = 25;
const WINDOWS_PER_BROWSER = 4;
const enabled = SPACE_DEV_TOOLS;

const TOPICS = ["Docs", "Mail", "News", "Video", "Music", "Shop", "Maps", "Code", "Notes", "Photos"];

/** `count` tabs in browsers of up to 4 windows × 25 tabs. Deterministic. */
export function scaleFixtureBrowsers(count: number): DetectedBrowser[] {
  const browsers: DetectedBrowser[] = [];
  const perBrowser = TABS_PER_WINDOW * WINDOWS_PER_BROWSER;
  for (let b = 0; b * perBrowser < count; b++) {
    const id = `fixture-${String(b + 1).padStart(2, "0")}`;
    const tabs: BrowserTab[] = [];
    const inBrowser = Math.min(perBrowser, count - b * perBrowser);
    for (let i = 0; i < inBrowser; i++) {
      const tabId = 900000 + b * perBrowser + i;
      const windowId = 9000 + b * WINDOWS_PER_BROWSER + Math.floor(i / TABS_PER_WINDOW);
      const topic = TOPICS[(b + i) % TOPICS.length];
      tabs.push({
        tabId,
        windowId,
        index: i % TABS_PER_WINDOW,
        title: `${topic} · test tab ${b * perBrowser + i + 1}`,
        url: `https://${topic.toLowerCase()}.test-${b + 1}.invalid/page/${i + 1}`,
        active: i % TABS_PER_WINDOW === 0,
      });
    }
    browsers.push({
      id,
      osBrowserId: id,
      displayName: `Test ${String(b + 1).padStart(2, "0")}`,
      tabs,
      running: true,
      extensionConnected: true,
      extensionInstalled: true,
      activationState: "active",
      tabCount: tabs.length,
      lastSyncSecs: 0,
    });
  }
  return browsers;
}

const readSize = (): ScaleFixtureSize => {
  if (!enabled) return 0;
  try {
    const value = Number(localStorage.getItem(STORAGE_KEY));
    return (SCALE_FIXTURE_SIZES as readonly number[]).includes(value) ? (value as ScaleFixtureSize) : 0;
  } catch {
    return 0;
  }
};

let size: ScaleFixtureSize = readSize();
const listeners = new Set<() => void>();

export const scaleFixture = {
  enabled,
  get: (): ScaleFixtureSize => size,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Off → 500 → 1,000 → off. */
  cycle: (): void => {
    if (!enabled) return;
    const index = SCALE_FIXTURE_SIZES.indexOf(size);
    size = SCALE_FIXTURE_SIZES[(index + 1) % SCALE_FIXTURE_SIZES.length];
    try {
      if (size) localStorage.setItem(STORAGE_KEY, String(size));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage unavailable: the choice lasts until reload */
    }
    for (const listener of listeners) listener();
  },
};
