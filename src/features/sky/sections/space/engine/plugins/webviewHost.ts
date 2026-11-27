import {
  closeLiveWebview,
  hideLiveWebview,
  onLiveWebviewLoaded,
  openLiveWebview,
  roundRect,
  setLiveWebviewBounds,
  type WebviewRect,
} from "./nativeWebview";
import type { ScreenRect, SpacePlugin, SpacePluginContext, SpacePluginFactory } from "./types";

/**
 * The live webview host (plans/SPACE_ENGINE.md §6.1): Space's one native webview,
 * handed off with a card.
 *
 * Open (SPACE-43): the card is lifted out of the scene into the presentation box while
 * the camera flies to it; meanwhile the page loads in the webview, parked out of sight
 * at the box's size. The webview is laid over the card only when
 * - nothing moves (camera, cards, the card's rise), Space is on screen (not frozen),
 * - the card is a DOM card fully inside the stage,
 * - and the page has finished loading (or LOAD_WAIT_MS passed),
 * so it never trails the camera (SPACE-53) and never shows a blank page: until then the
 * card shows its picture. It hides on the first frame anything moves.
 *
 * Leave: when the engine puts the card back (focus left it, the camera moved after it
 * arrived, or the card disappeared) or `close()` is called, the webview goes first and
 * the card sinks back showing its picture.
 *
 * One webview at a time (SPACE-46). Native calls run one after another, in order.
 */

/** The native side, injectable for tests. */
export type NativeWebview = {
  open: (url: string, rect: WebviewRect) => Promise<void>;
  setBounds: (rect: WebviewRect) => Promise<void>;
  hide: () => Promise<void>;
  close: () => Promise<void>;
  /** Called whenever the webview finishes loading a page. Returns the unsubscribe. */
  onLoaded: (listener: (url: string) => void) => () => void;
};

export const tauriWebview: NativeWebview = {
  open: openLiveWebview,
  setBounds: setLiveWebviewBounds,
  hide: hideLiveWebview,
  close: closeLiveWebview,
  onLoaded: onLiveWebviewLoaded,
};

/** Show the page anyway if it has not finished loading after this long (slow sites). */
export const LOAD_WAIT_MS = 5000;

/** Where the webview waits while its page loads: far outside the window (same as Rust's hide). */
const PARKED = -32000;

export type HandoffTiming = {
  /** From `open()` to the page on screen: flight, rise and loading together. */
  openMs: number;
  /** From the card settling (page ready) to the page on screen: the handoff itself. */
  switchMs: number;
};

export type LiveWebviewState = {
  /** The card the webview belongs to, or null when nothing is open. */
  cardId: string | null;
  url: string | null;
  /** On screen now (false while hidden for motion, loading, frozen or off-stage). */
  shown: boolean;
  /** The page finished loading (or the wait ran out). */
  ready: boolean;
  /** The last open's timings, once it was shown. */
  timing: HandoffTiming | null;
  /** The last native error, if any. */
  error: string | null;
};

export type WebviewHost = {
  /** The plugin to add with `engine.addPlugin`. */
  plugin: SpacePluginFactory;
  /** Present `cardId` and put `url` live over it once it is in place. */
  open: (cardId: string, url: string) => void;
  /** Leave: the webview goes, the card sinks back. */
  close: () => void;
  state: () => LiveWebviewState;
  subscribe: (listener: () => void) => () => void;
};

export const WEBVIEW_PLUGIN_ID = "live-webview";

/** A card's box (stage px) as a rectangle in the Sky window (CSS px). */
export function toWindowRect(card: ScreenRect, stage: ScreenRect): ScreenRect {
  return { x: stage.x + card.x, y: stage.y + card.y, width: card.width, height: card.height };
}

/** `inner` lies inside `outer`, allowing `slack` px on each side for rounding. */
export function fitsInside(inner: ScreenRect, outer: ScreenRect, slack = 1): boolean {
  return (
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.width <= outer.x + outer.width + slack &&
    inner.y + inner.height <= outer.y + outer.height + slack
  );
}

function sameRect(a: WebviewRect, b: WebviewRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export type HostClock = {
  now: () => number;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};

const browserClock: HostClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export function createWebviewHost(
  native: NativeWebview = tauriWebview,
  report: (message: string, error: unknown) => void = (message, error) => console.error(message, error),
  clock: HostClock = browserClock,
): WebviewHost {
  let ctx: SpacePluginContext | null = null;
  let target: { cardId: string; url: string } | null = null;
  /** The native webview exists, showing this url. */
  let loadedUrl: string | null = null;
  /** The page finished loading (or the wait ran out). */
  let ready = false;
  let readyTimer: unknown = null;
  /** Where it is on screen, or null while hidden. */
  let shownAt: WebviewRect | null = null;
  let error: string | null = null;
  let openedAt = 0;
  let timing: HandoffTiming | null = null;
  let timed = false;
  let stopLoaded: (() => void) | null = null;
  let snapshot: LiveWebviewState = { cardId: null, url: null, shown: false, ready: false, timing: null, error: null };
  let queue: Promise<void> = Promise.resolve();
  const listeners = new Set<() => void>();

  const emit = () => {
    const next: LiveWebviewState = {
      cardId: target?.cardId ?? null,
      url: target?.url ?? null,
      shown: shownAt !== null,
      ready,
      timing,
      error,
    };
    if (
      next.cardId === snapshot.cardId &&
      next.url === snapshot.url &&
      next.shown === snapshot.shown &&
      next.ready === snapshot.ready &&
      next.timing === snapshot.timing &&
      next.error === snapshot.error
    ) {
      return;
    }
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  const run = (label: string, call: () => Promise<void>, onError?: () => void, onDone?: () => void) => {
    queue = queue.then(call).then(
      () => {
        onDone?.();
        if (error === null) return;
        error = null;
        emit();
      },
      (cause: unknown) => {
        report(`[space] live webview ${label} failed`, cause);
        error = `${label}: ${String(cause)}`;
        onError?.();
        emit();
      },
    );
  };

  const clearReadyTimer = () => {
    if (readyTimer !== null) clock.clearTimeout(readyTimer);
    readyTimer = null;
  };

  const markReady = () => {
    clearReadyTimer();
    if (ready || !target) return;
    ready = true;
    emit();
    ctx?.requestFrame();
  };

  /** Load `url` out of sight at the size it will be shown at. */
  const preload = (url: string) => {
    loadedUrl = url;
    ready = false;
    shownAt = null;
    clearReadyTimer();
    readyTimer = clock.setTimeout(markReady, LOAD_WAIT_MS);
    const box = ctx?.presentBox() ?? { width: 800, height: 600 };
    const parked = roundRect({ x: PARKED, y: PARKED, width: box.width, height: box.height });
    run(
      "open",
      () => native.open(url, parked),
      () => {
        // Not opened: the next frame tries again.
        if (loadedUrl !== url) return;
        loadedUrl = null;
        shownAt = null;
      },
    );
  };

  const hide = () => {
    if (!shownAt) return;
    shownAt = null;
    if (loadedUrl !== null) run("hide", () => native.hide());
    emit();
  };

  const show = (rect: WebviewRect) => {
    if (shownAt && sameRect(shownAt, rect)) return;
    shownAt = rect;
    const switchFrom = clock.now();
    const first = !timed;
    timed = true;
    run(
      "move",
      () => native.setBounds(rect),
      undefined,
      () => {
        if (!first) return;
        const end = clock.now();
        timing = { openMs: Math.round(end - openedAt), switchMs: Math.round(end - switchFrom) };
        emit();
      },
    );
    emit();
  };

  const close = () => {
    const leaving = target;
    target = null;
    shownAt = null;
    ready = false;
    clearReadyTimer();
    if (leaving && ctx?.presentedCardId() === leaving.cardId) ctx.presentCard(null);
    if (loadedUrl !== null) {
      loadedUrl = null;
      run("close", () => native.close());
    }
    emit();
  };

  /** Decide, for the frame just drawn, whether the webview is shown and where. */
  const update = (moving: boolean) => {
    if (!ctx || !target) return;
    // The engine put the card back (focus left it, the camera moved, the card went).
    if (ctx.presentedCardId() !== target.cardId) return close();
    if (loadedUrl === null) preload(target.url);
    if (moving || !ready || ctx.mode() === "frozen") return hide();
    const card = ctx.cardRect(target.cardId);
    const stage = ctx.stageRect();
    if (!card || !stage) return hide();
    const rect = roundRect(toWindowRect(card, stage));
    if (!fitsInside(rect, stage)) return hide();
    show(rect);
  };

  const plugin: SpacePlugin = {
    id: WEBVIEW_PLUGIN_ID,
    onFrame: (frame) => update(frame.moving),
    onModeChange: (mode) => {
      if (mode === "frozen") hide();
    },
    dispose: () => {
      close();
      stopLoaded?.();
      stopLoaded = null;
      ctx = null;
    },
  };

  return {
    plugin: (context) => {
      ctx = context;
      stopLoaded?.();
      stopLoaded = native.onLoaded(() => {
        if (target && loadedUrl === target.url) markReady();
      });
      return plugin;
    },
    open(cardId, url) {
      if (!ctx) return;
      if (target && target.cardId !== cardId) {
        // Another card was live: it sinks back while the new one rises.
        if (ctx.presentedCardId() === target.cardId) ctx.presentCard(null);
        hide();
      }
      target = { cardId, url };
      openedAt = clock.now();
      timed = false;
      timing = null;
      ctx.presentCard(cardId);
      if (loadedUrl !== url) preload(url);
      emit();
      ctx.requestFrame();
    },
    close,
    state: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
