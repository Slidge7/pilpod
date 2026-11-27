import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));

import { CARD_HEIGHT, CARD_WIDTH, type SpaceCard, type SpaceWorld } from "../../lib/layout";
import type { ProjectedCard } from "../../lib/renderer";
import type { PowerMode } from "../power";
import { cardScreenRect, placeCards } from "../render/domPlacer";
import type { PluginFrame, ScreenRect, SpacePluginContext } from "../plugins/types";
import {
  LOAD_WAIT_MS,
  createWebviewHost,
  fitsInside,
  toWindowRect,
  type HostClock,
  type NativeWebview,
} from "../plugins/webviewHost";
import { engine, fakeDom } from "./harness";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeNative() {
  const calls: unknown[][] = [];
  const loaded = new Set<(url: string) => void>();
  const native: NativeWebview = {
    open: async (url, rect) => void calls.push(["open", url, rect]),
    setBounds: async (rect) => void calls.push(["setBounds", rect]),
    hide: async () => void calls.push(["hide"]),
    close: async () => void calls.push(["close"]),
    onLoaded: (listener) => {
      loaded.add(listener);
      return () => loaded.delete(listener);
    },
  };
  /** The page finished loading. */
  const finish = (url = "") => loaded.forEach((listener) => listener(url));
  return { native, calls, finish, listeners: () => loaded.size };
}

/** A manual clock for the host's load wait. */
function manualClock() {
  let now = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  let next = 1;
  const clock: HostClock = {
    now: () => now,
    setTimeout: (callback, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout: (id) => void timers.delete(id as number),
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.callback();
    }
  };
  return { clock, advance };
}

/** A plugin context whose card box, stage, mode and world the test sets. */
function fakeContext() {
  const state = {
    mode: "idle" as PowerMode,
    card: { x: 100, y: 50, width: 264, height: 270 } as ScreenRect | null,
    stage: { x: 0, y: 40, width: 1200, height: 800 } as ScreenRect | null,
    cardIds: ["tab:1"],
    presented: null as string | null,
    frames: 0,
  };
  const context: SpacePluginContext = {
    world: () => ({ cards: state.cardIds.map((id) => ({ id })) }) as unknown as SpaceWorld,
    camera: {
      current: {} as never,
      goal: {} as never,
      width: 1200,
      height: 800,
      project: () => ({}) as never,
      position: { x: 0, y: 0, z: 0 },
    },
    mode: () => state.mode,
    requestFrame: () => void (state.frames += 1),
    cardRect: () => state.card,
    stageRect: () => state.stage,
    presentCard: (cardId) => void (state.presented = cardId),
    presentedCardId: () => state.presented,
    presentBox: () => ({ x: 300, y: 84, width: 600, height: 613.6 }),
    room: () => null,
  };
  return { state, context };
}

const rest: PluginFrame = { dt: 1 / 60, time: 1, cameraMoving: false, moving: false };
const flying: PluginFrame = { dt: 1 / 60, time: 1, cameraMoving: true, moving: true };
const easing: PluginFrame = { dt: 1 / 60, time: 1, cameraMoving: false, moving: true };

function setup() {
  const { native, calls, finish, listeners } = fakeNative();
  const { state, context } = fakeContext();
  const { clock, advance } = manualClock();
  const report = vi.fn();
  const host = createWebviewHost(native, report, clock);
  const plugin = host.plugin(context);
  return { host, plugin, state, calls, report, finish, advance, listeners, native, context, clock };
}

/** Where the host parks the webview while its page loads: out of sight, at the box's size. */
const parked = { x: -32000, y: -32000, width: 600, height: 614 };
const at = { x: 100, y: 90, width: 264, height: 270 };

describe("live webview rect maths", () => {
  it("a card's box is centred on its projected point and scaled", () => {
    expect(cardScreenRect(500, 300, 1)).toEqual({ x: 368, y: 165, width: CARD_WIDTH, height: CARD_HEIGHT });
    expect(cardScreenRect(500, 300, 1.5)).toEqual({ x: 302, y: 97.5, width: 396, height: 405 });
  });

  it("matches the transform the DOM card is placed with", () => {
    const node = { style: {} as Record<string, string>, hidden: true, classList: { toggle: () => {} } };
    (node.style as unknown as { setProperty: () => void }).setProperty = () => {};
    const card = { id: "tab:1" } as SpaceCard;
    const projected = {
      card,
      p: { x: 612.5, y: 333.25, scale: 1.2, depth: 900, visible: true },
      scale: 1.2,
      full: true,
      far: false,
      matched: true,
      dimmed: false,
      glow: 0,
      tilt: 0,
    } as unknown as ProjectedCard;
    placeCards(new Map([["tab:1", node as unknown as HTMLElement]]), [projected], {
      focusedCardId: null,
      liftingCardId: null,
    });
    const box = cardScreenRect(612.5, 333.25, 1.2);
    expect(node.style.transform).toBe(`translate3d(${box.x}px, ${box.y}px, 0) scale(1.2)`);
  });

  it("moves stage boxes into the window and checks they fit", () => {
    const stage = { x: 10, y: 40, width: 800, height: 600 };
    expect(toWindowRect({ x: 5, y: 6, width: 100, height: 50 }, stage)).toEqual({
      x: 15,
      y: 46,
      width: 100,
      height: 50,
    });
    expect(fitsInside({ x: 10, y: 40, width: 800, height: 600 }, stage)).toBe(true);
    expect(fitsInside({ x: 9.5, y: 40, width: 800, height: 600 }, stage)).toBe(true);
    expect(fitsInside({ x: 0, y: 40, width: 100, height: 100 }, stage)).toBe(false);
    expect(fitsInside({ x: 700, y: 600, width: 200, height: 100 }, stage)).toBe(false);
  });
});

describe("live webview host", () => {
  it("presents the card, loads the page out of sight, and shows it on the card once loaded", async () => {
    const { host, plugin, state, calls, finish } = setup();
    host.open("tab:1", "https://example.com/");
    expect(state.presented).toBe("tab:1");
    expect(state.frames).toBe(1);
    plugin.onFrame?.(rest);
    await flush();
    // Loading: the card shows its picture; nothing is on screen yet.
    expect(calls).toEqual([["open", "https://example.com/", parked]]);
    expect(host.state()).toMatchObject({ cardId: "tab:1", shown: false, ready: false });

    finish("https://example.com/");
    expect(state.frames).toBe(2);
    plugin.onFrame?.(rest);
    await flush();
    expect(calls[1]).toEqual(["setBounds", at]);
    expect(host.state()).toMatchObject({ shown: true, ready: true, error: null });
    expect(host.state().timing).toEqual({ openMs: 0, switchMs: 0 });
  });

  it("shows a slow page anyway after the load wait", async () => {
    const { host, plugin, calls, advance } = setup();
    host.open("tab:1", "https://slow.example/");
    plugin.onFrame?.(rest);
    advance(LOAD_WAIT_MS - 1);
    plugin.onFrame?.(rest);
    expect(host.state().shown).toBe(false);
    advance(1);
    plugin.onFrame?.(rest);
    await flush();
    expect(calls[calls.length - 1]).toEqual(["setBounds", at]);
    expect(host.state().timing?.openMs).toBe(LOAD_WAIT_MS);
  });

  it("is never shown while the camera or a card moves, and comes back where the card settled", async () => {
    const { host, plugin, state, calls, finish } = setup();
    host.open("tab:1", "https://example.com/");
    finish();
    plugin.onFrame?.(flying);
    expect(host.state().shown).toBe(false);
    plugin.onFrame?.(rest);
    plugin.onFrame?.(flying);
    expect(host.state().shown).toBe(false);
    plugin.onFrame?.(easing);
    expect(host.state().shown).toBe(false);
    state.card = { x: 300, y: 200, width: 330, height: 337.5 };
    plugin.onFrame?.(rest);
    plugin.onFrame?.(rest);
    await flush();
    expect(calls).toEqual([
      ["open", "https://example.com/", parked],
      ["setBounds", at],
      ["hide"],
      ["setBounds", { x: 300, y: 240, width: 330, height: 338 }],
    ]);
  });

  it("hides when frozen, off the stage, or not a DOM card, and shows again after", async () => {
    const { host, plugin, state, calls, finish } = setup();
    host.open("tab:1", "https://example.com/");
    finish();
    plugin.onFrame?.(rest);

    plugin.onModeChange?.("frozen");
    state.mode = "frozen";
    plugin.onFrame?.(rest);
    state.mode = "idle";
    plugin.onModeChange?.("idle");
    plugin.onFrame?.(rest);

    state.card = { x: 1100, y: 50, width: 264, height: 270 };
    plugin.onFrame?.(rest);
    state.card = null;
    plugin.onFrame?.(rest);
    state.card = { x: 100, y: 50, width: 264, height: 270 };
    plugin.onFrame?.(rest);
    await flush();

    expect(calls.slice(1)).toEqual([["setBounds", at], ["hide"], ["setBounds", at], ["hide"], ["setBounds", at]]);
  });

  it("leaves when the engine puts the card back: the webview closes", async () => {
    const { host, plugin, state, calls, finish } = setup();
    host.open("tab:1", "https://example.com/");
    finish();
    plugin.onFrame?.(rest);
    state.presented = null; // focus moved away, or the camera moved
    plugin.onFrame?.(flying);
    await flush();
    expect(calls.map((c) => c[0])).toEqual(["open", "setBounds", "close"]);
    expect(host.state()).toMatchObject({ cardId: null, shown: false });
  });

  it("close() puts the card back and closes the webview, once", async () => {
    const { host, plugin, state, calls, finish } = setup();
    host.open("tab:1", "https://example.com/");
    finish();
    plugin.onFrame?.(rest);
    host.close();
    host.close();
    await flush();
    expect(state.presented).toBeNull();
    expect(calls.map((c) => c[0])).toEqual(["open", "setBounds", "close"]);
  });

  it("keeps one webview: another card sinks the first and navigates the same webview", async () => {
    const { host, plugin, state, calls, finish } = setup();
    host.open("tab:1", "https://a.example/");
    finish();
    plugin.onFrame?.(rest);
    state.cardIds.push("tab:2");
    state.card = { x: 400, y: 100, width: 264, height: 270 };
    host.open("tab:2", "https://b.example/");
    expect(state.presented).toBe("tab:2");
    plugin.onFrame?.(rest);
    expect(host.state().shown).toBe(false);
    finish();
    plugin.onFrame?.(rest);
    await flush();
    expect(calls).toEqual([
      ["open", "https://a.example/", parked],
      ["setBounds", at],
      ["hide"],
      ["open", "https://b.example/", parked],
      ["setBounds", { x: 400, y: 140, width: 264, height: 270 }],
    ]);
  });

  it("retries an open that failed, and reports it", async () => {
    const { host, plugin, calls, report, native, finish } = setup();
    native.open = async () => {
      throw new Error("no sky window");
    };
    host.open("tab:1", "https://example.com/");
    await flush();
    expect(report).toHaveBeenCalledTimes(1);
    expect(host.state()).toMatchObject({ shown: false, error: expect.stringContaining("no sky window") });

    native.open = async (url, rect) => void calls.push(["open", url, rect]);
    plugin.onFrame?.(flying);
    finish();
    plugin.onFrame?.(rest);
    await flush();
    expect(calls).toEqual([
      ["open", "https://example.com/", parked],
      ["setBounds", at],
    ]);
    expect(host.state()).toMatchObject({ shown: true, error: null });
  });

  it("dispose closes once and stops listening", async () => {
    const { host, plugin, calls, listeners } = setup();
    host.open("tab:1", "https://example.com/");
    expect(listeners()).toBe(1);
    plugin.dispose();
    await flush();
    expect(calls.map((c) => c[0])).toEqual(["open", "close"]);
    expect(listeners()).toBe(0);
  });
});

describe("live webview in the engine", () => {
  function liveEngine() {
    const { e, fake } = engine();
    const { native, calls, finish } = fakeNative();
    const host = createWebviewHost(native);
    e.addPlugin(host.plugin);
    // After the host decided: was the webview on screen during a moving frame?
    const shownWhileMoving: boolean[] = [];
    e.addPlugin(() => ({
      id: "watch",
      onFrame: (frame) => {
        if (frame.moving) shownWhileMoving.push(host.state().shown);
      },
      dispose: () => {},
    }));
    const { dom, cardNodes } = fakeDom(e.getWorld().cards.map((c) => c.id));
    e.attach(dom);
    fake.advance(3000);
    const card = e.getWorld().cards.find((c) => c.kind === "tab");
    if (!card || card.kind !== "tab") throw new Error("test world has a tab");
    return { e, fake, host, calls, finish, shownWhileMoving, card, cardNodes };
  }

  it("flies, lifts the card into the presentation box, then lays the page exactly on it", async () => {
    const { e, fake, host, calls, finish, shownWhileMoving, card, cardNodes } = liveEngine();
    e.focusCard(card);
    host.open(card.id, "https://example.com/");
    fake.advance(300);
    finish();
    fake.advance(4000);
    await flush();

    expect(shownWhileMoving.length).toBeGreaterThan(5);
    expect(shownWhileMoving.every((shown) => !shown)).toBe(true);
    expect(host.state().shown).toBe(true);
    const box = e.presentBox();
    expect(e.cardRect(card.id)).toEqual(box);
    expect(calls[calls.length - 1]).toEqual([
      "setBounds",
      {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.x + box.width) - Math.round(box.x),
        height: Math.round(box.y + box.height) - Math.round(box.y),
      },
    ]);
    // The DOM card is in the box too, above every other card, showing its picture.
    const node = cardNodes.get(card.id)!;
    expect(node.style.transform).toBe(`translate3d(${box.x}px, ${box.y}px, 0) scale(${box.width / CARD_WIDTH})`);
    expect(node.style.zIndex).toBe("20900");
    expect(node.classList.toggle).toHaveBeenCalledWith("is-presented", true);
  });

  it("finds the card nearest the middle of the screen (the dev panel's Open card)", () => {
    const { e, fake, card } = liveEngine();
    e.focusCard(card);
    fake.advance(4000);
    expect(e.cardNearestCentre((c) => c.kind === "tab")?.id).toBe(card.id);
    expect(e.cardNearestCentre(() => false)).toBeNull();
    e.detach();
    expect(e.cardNearestCentre()).toBeNull();
  });

  it("leaves when the camera moves after arriving: the page goes, the card sinks back", async () => {
    const { e, fake, host, calls, finish, card, cardNodes } = liveEngine();
    e.focusCard(card);
    host.open(card.id, "https://example.com/");
    finish();
    fake.advance(4000);
    expect(host.state().shown).toBe(true);

    e.zoomStep(2);
    fake.tick();
    expect(host.state()).toMatchObject({ cardId: null, shown: false });
    expect(e.presentedCardId()).toBeNull();
    fake.advance(4000);
    await flush();
    expect(calls[calls.length - 1]).toEqual(["close"]);
    expect(cardNodes.get(card.id)!.classList.toggle).toHaveBeenLastCalledWith("is-presented", false);
    expect(e.cardRect(card.id)).not.toEqual(e.presentBox());
  });

  it("leaves when the focus leaves the card (Esc steps back), and on dispose", async () => {
    const { e, fake, host, calls, finish, card } = liveEngine();
    e.focusCard(card);
    host.open(card.id, "https://example.com/");
    finish();
    fake.advance(4000);
    expect(e.stepBack(false)).not.toBeNull();
    fake.tick();
    expect(host.state().cardId).toBeNull();

    e.focusCard(card);
    host.open(card.id, "https://example.com/");
    fake.advance(4000);
    e.detach();
    expect(host.state().shown).toBe(false);
    e.dispose();
    await flush();
    expect(calls[calls.length - 1]).toEqual(["close"]);
  });
});
