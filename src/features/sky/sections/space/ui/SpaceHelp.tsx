import { useState, useSyncExternalStore } from "react";
import "./SpaceHelp.css";
import { devMetrics } from "../dev/devMetrics";
import { scaleFixture } from "../dev/scaleFixture";
import type { SpaceEngine } from "../engine/SpaceEngine";
import type { SpaceCard } from "../lib/layout";
import type { WebviewHost } from "../engine/plugins/webviewHost";

/** The controls guide behind the camera pod's "?". Also the stage's accessible description. */
export function SpaceHelp({
  open,
  engine,
  liveWebview,
}: {
  open: boolean;
  engine: SpaceEngine;
  liveWebview: WebviewHost;
}) {
  return (
    <div id="space-instructions" className="sky-space-help" hidden={!open} data-space-ui>
      <span>
        <kbd>Drag</kbd> Pan across space · <kbd>Click empty</kbd> Unselect browser
      </span>
      <span>
        <kbd>Scroll</kbd> Move in / out · Hover floating orb to <kbd>Rotate ↔ / Tilt ↕ / Pin</kbd>
      </span>
      <span>
        <kbd>Right-drag</kbd> Orbit &amp; tilt 3D · Card top <kbd>↕</kbd> adjusts height
      </span>
      <span>
        <kbd>WASD</kbd> Fly · <kbd>Q</kbd>/<kbd>E</kbd> Rotate · <kbd>Shift</kbd> Boost
      </span>
      <span>
        <kbd>Tab</kbd> Hop tabs (map focused) · <kbd>Space</kbd> Orbit · <kbd>1–9</kbd> Browser · <kbd>Esc</kbd> Step
        back
      </span>
      {scaleFixture.enabled ? <DevLiveWebview engine={engine} liveWebview={liveWebview} /> : null}
      {scaleFixture.enabled ? <DevFixtureToggle /> : null}
    </div>
  );
}

/** Dev tools only: add 500 or 1,000 test cards to measure Space at scale; last 360° load time. */
function DevFixtureToggle() {
  const size = useSyncExternalStore(scaleFixture.subscribe, scaleFixture.get);
  const dome = useSyncExternalStore(devMetrics.subscribe, devMetrics.getDomeLoad);
  const forceIpc = useSyncExternalStore(devMetrics.subscribe, devMetrics.getForceIpc);
  const frames = useSyncExternalStore(devMetrics.subscribe, devMetrics.getFrameStats);
  const paused = useSyncExternalStore(devMetrics.subscribe, devMetrics.getPauseWorld);
  const long = useSyncExternalStore(devMetrics.subscribe, devMetrics.getLongFrames);
  const domOff = useSyncExternalStore(devMetrics.subscribe, devMetrics.getDomCardsOff);
  const glass = useSyncExternalStore(devMetrics.subscribe, devMetrics.getGlass);
  return (
    <span className="sky-space-help__dev">
      Dev · test cards{" "}
      <button type="button" className="sky-btn" onClick={scaleFixture.cycle}>
        {size ? `${size.toLocaleString("en-US")} on` : "Off"}
      </button>
      · live data{" "}
      <button type="button" className="sky-btn" onClick={devMetrics.togglePauseWorld}>
        {paused ? "Paused" : "On"}
      </button>
      · DOM cards{" "}
      <button type="button" className="sky-btn" onClick={devMetrics.toggleDomCardsOff}>
        {domOff ? "Off (canvas only)" : "On"}
      </button>
      · glass{" "}
      <button type="button" className="sky-btn" onClick={devMetrics.cycleGlass}>
        {glass === "on" ? "On" : glass === "signs-off" ? "Off on signs" : "Off"}
      </button>
      · 360° via{" "}
      <button type="button" className="sky-btn" onClick={devMetrics.toggleForceIpc}>
        {forceIpc ? "IPC (old)" : "Asset"}
      </button>
      {frames ? (
        <span>
          · frames {frames.fps}/s, JS {frames.avgWorkMs} ms avg / {frames.worstWorkMs} max, longest gap{" "}
          {frames.worstGapMs} ms{frames.heapMb !== null ? `, JS heap ${frames.heapMb} MB` : ""} (walls{" "}
          {frames.split.walls} · scene {frames.split.scene} · place {frames.split.place} · mounts {frames.split.mounts}{" "}
          ms) · React {frames.react.commits} commits {frames.react.ms} ms · world builds {frames.builds.count} (
          {frames.builds.ms} ms) · mount changes {frames.mountChanges} · slot renders {frames.slotRenders}
          {frames.named ? ` · ${frames.named}` : ""}
        </span>
      ) : null}
      {long ? (
        <span>
          · frames over 50 ms: {long.count}
          {long.count
            ? ` (avg tasks ${long.tasksMs} · rAF ${long.rafMs} · style/layout/paint ${long.renderMs} · forced layout ${long.forcedMs} ms${long.worstScript ? `; longest script ${long.worstScript}` : ""})`
            : ""}
        </span>
      ) : null}
      {dome ? (
        <span>
          · last 360° load {dome.ms} ms via {dome.via} ({dome.label})
        </span>
      ) : null}
    </span>
  );
}

/**
 * Dev tools only (SPACE-42/43): lift a tab card out of the scene and put its page live over
 * it, with the handoff timings: the focused card, or else the one nearest the middle of the
 * screen. Moving the camera or Esc leaves.
 */
function DevLiveWebview({ engine, liveWebview }: { engine: SpaceEngine; liveWebview: WebviewHost }) {
  const live = useSyncExternalStore(liveWebview.subscribe, liveWebview.state);
  const [note, setNote] = useState<string | null>(null);
  const openCard = () => {
    const isWebTab = (card: SpaceCard) => card.kind === "tab" && /^https?:/.test(card.tab.url);
    // The focused card if it is a web tab, else the web tab nearest the middle of the screen.
    const focusedId = engine.selection.get().focusedCardId;
    const focused = focusedId ? engine.getWorld().cards.find((c) => c.id === focusedId) : undefined;
    const card = focused && isWebTab(focused) ? focused : engine.cardNearestCentre(isWebTab);
    if (!card || card.kind !== "tab") {
      setNote("no tab card with a web page on screen: zoom in on one first");
      return;
    }
    setNote(null);
    if (card.id !== focusedId) engine.focusCard(card);
    liveWebview.open(card.id, card.tab.url);
  };
  const timing = live.timing ? ` · opened in ${live.timing.openMs} ms, switch ${live.timing.switchMs} ms` : "";
  const state = live.cardId
    ? live.shown
      ? "live (move the camera or press Esc to leave)"
      : live.ready
        ? "waiting (moving or off-stage)"
        : "loading the page"
    : "closed";
  const status = note ?? live.error ?? `${state}${timing}`;
  return (
    <span className="sky-space-help__dev">
      Dev · live webview{" "}
      <button type="button" className="sky-btn" onClick={openCard}>
        Open card
      </button>
      <button type="button" className="sky-btn" onClick={liveWebview.close}>
        Close
      </button>
      <span>· {status}</span>
    </span>
  );
}
