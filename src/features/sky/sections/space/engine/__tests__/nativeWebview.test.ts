import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve());
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import {
  closeLiveWebview,
  hideLiveWebview,
  openLiveWebview,
  roundRect,
  setLiveWebviewBounds,
} from "../plugins/nativeWebview";

describe("nativeWebview", () => {
  beforeEach(() => invoke.mockClear());

  it("calls the Rust commands with whole-pixel rects", async () => {
    await openLiveWebview("https://example.com/", { x: 10.4, y: 20.6, width: 300.2, height: 200.5 });
    await setLiveWebviewBounds({ x: 0, y: 0, width: 100, height: 50 });
    await hideLiveWebview();
    await closeLiveWebview();
    expect(invoke.mock.calls).toEqual([
      ["space_webview_open", { url: "https://example.com/", rect: { x: 10, y: 21, width: 301, height: 200 } }],
      ["space_webview_set_bounds", { rect: { x: 0, y: 0, width: 100, height: 50 } }],
      ["space_webview_hide"],
      ["space_webview_close"],
    ]);
  });

  it("rounds edges, not sizes, so the webview covers the card it sits on", () => {
    expect(roundRect({ x: 0.5, y: 0.5, width: 1, height: 1 })).toEqual({ x: 1, y: 1, width: 1, height: 1 });
    expect(roundRect({ x: 10.6, y: 0, width: 10.6, height: 5 })).toEqual({ x: 11, y: 0, width: 10, height: 5 });
  });
});
