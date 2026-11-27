/**
 * Timings shown in the Space help panel ("?"), next to the test-card switch, so they
 * can be read off the screen while measuring. Recorded only when Space's dev tools are
 * on (dev and measurement builds, see devTools.ts); nothing in a normal release.
 */

import { SPACE_DEV_TOOLS } from "./devTools";

export type ImageLoadTiming = { ms: number; via: "asset" | "ipc"; label: string };

/** Frames over the last second: delivered rate, JS work per frame, longest gap. */
export type FrameStats = {
  fps: number;
  avgWorkMs: number;
  worstWorkMs: number;
  worstGapMs: number;
  /** Chromium only: JS heap in use, MB. */
  heapMb: number | null;
  /** Average JS per frame in each part of the engine's frame, ms. */
  split: Record<FramePhase, number>;
  /** Over the last second: Space's React commits and their render time (Profiler). */
  react: { commits: number; ms: number };
  /** Over the last second: world rebuilds from live data and their time. */
  builds: { count: number; ms: number };
  /** Over the last second: changes to the set of mounted cards handed to React. */
  mountChanges: number;
  /** Over the last second: mounted card slots React rendered again (card content included). */
  slotRenders: number;
  /** Over the last second, by name: how often and how long (React parts, setWorld). */
  named: string;
};

/** Parts of the engine's frame timed separately: 360° walls, canvas scene, DOM placement, mounts. */
export type FramePhase = "walls" | "scene" | "place" | "mounts";

/**
 * Where long frames (over 50 ms, the browser's Long Animation Frame threshold) spent
 * their time over the last second. The frames the meter counts but this misses were
 * under 50 ms. Time the WebView spends after the main thread (compositor, GPU) is not
 * in here: it shows as gaps longer than these frames.
 */
export type LongFrameStats = {
  count: number;
  /** Tasks before the frame's rendering started (React commits, input, timers). */
  tasksMs: number;
  /** requestAnimationFrame callbacks (the Space engine's frame). */
  rafMs: number;
  /** Style, layout, paint and commit to the compositor. */
  renderMs: number;
  /** Style and layout forced from script (reading layout after writing styles). */
  forcedMs: number;
  /** The longest script seen, "function @ invoker (ms)". */
  worstScript: string | null;
};

type LoafScript = {
  duration: number;
  invoker?: string;
  sourceFunctionName?: string;
  forcedStyleAndLayoutDuration?: number;
};
type LoafEntry = PerformanceEntry & {
  renderStart: number;
  styleAndLayoutStart: number;
  scripts?: readonly LoafScript[];
};

const heapMb = (): number | null => {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? Math.round(memory.usedJSHeapSize / 1048576) : null;
};

let lastDomeLoad: ImageLoadTiming | null = null;
let frameStats: FrameStats | null = null;
let longFrames: LongFrameStats | null = null;
const loaf = { start: 0, count: 0, tasks: 0, raf: 0, render: 0, forced: 0, worst: 0, worstLabel: "" };
let loafObserver: PerformanceObserver | null = null;

const round1 = (ms: number) => Math.round(ms * 10) / 10;

function recordLongFrame(entry: LoafEntry): void {
  const end = entry.startTime + entry.duration;
  const renderStart = entry.renderStart || end;
  const layoutStart = entry.styleAndLayoutStart || end;
  loaf.count++;
  loaf.tasks += Math.max(0, renderStart - entry.startTime);
  loaf.raf += Math.max(0, layoutStart - renderStart);
  loaf.render += Math.max(0, end - layoutStart);
  for (const script of entry.scripts ?? []) {
    loaf.forced += script.forcedStyleAndLayoutDuration ?? 0;
    if (script.duration > loaf.worst) {
      loaf.worst = script.duration;
      loaf.worstLabel = `${script.sourceFunctionName || "(anonymous)"} @ ${script.invoker ?? "?"}`;
    }
  }
}

function summariseLongFrames(time: number): void {
  if (!loafObserver) return;
  const n = loaf.count;
  longFrames = {
    count: n,
    tasksMs: n ? round1(loaf.tasks / n) : 0,
    rafMs: n ? round1(loaf.raf / n) : 0,
    renderMs: n ? round1(loaf.render / n) : 0,
    forcedMs: n ? round1(loaf.forced / n) : 0,
    worstScript: loaf.worst ? `${loaf.worstLabel} (${Math.round(loaf.worst)} ms)` : null,
  };
  loaf.start = time;
  loaf.count = loaf.tasks = loaf.raf = loaf.render = loaf.forced = loaf.worst = 0;
  loaf.worstLabel = "";
}

function observeLongFrames(): void {
  if (loafObserver || typeof PerformanceObserver === "undefined") return;
  if (!PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) return;
  loafObserver = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) recordLongFrame(entry as LoafEntry);
  });
  loafObserver.observe({ type: "long-animation-frame", buffered: false });
}
const window1s = { start: 0, frames: 0, work: 0, worstWork: 0, worstGap: 0, last: 0 };
const phases: Record<FramePhase, number> = { walls: 0, scene: 0, place: 0, mounts: 0 };
const perSecond = { commits: 0, commitMs: 0, builds: 0, buildMs: 0, mountChanges: 0, slotRenders: 0 };
const named = new Map<string, { n: number; ms: number }>();
const formatNamed = (): string =>
  [...named]
    .filter(([, t]) => t.n)
    .map(([name, t]) => `${name} ${t.n}× ${round1(t.ms)} ms`)
    .join(" · ");
let forceIpc = false;
let pauseWorld = false;
let domCardsOff = false;
export type GlassMode = "on" | "signs-off" | "off";
let glass: GlassMode = "on";
const domCardListeners = new Set<() => void>();
const listeners = new Set<() => void>();

export const devMetrics = {
  getDomeLoad: (): ImageLoadTiming | null => lastDomeLoad,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Dev tools: keep the current world and ignore live data updates (leak hunting). */
  getPauseWorld: (): boolean => pauseWorld,
  togglePauseWorld: (): void => {
    if (!SPACE_DEV_TOOLS) return;
    pauseWorld = !pauseWorld;
    for (const listener of listeners) listener();
  },
  /**
   * Dev tools: draw every card on the canvas (no DOM cards), to see how much of a moving
   * frame the DOM cards cost the WebView. Always false when the dev tools are off.
   */
  getDomCardsOff: (): boolean => domCardsOff,
  toggleDomCardsOff: (): void => {
    if (!SPACE_DEV_TOOLS) return;
    domCardsOff = !domCardsOff;
    for (const listener of domCardListeners) listener();
    for (const listener of listeners) listener();
  },
  /** The engine redraws when the switch above changes (not on every metrics update). */
  subscribeDomCards: (listener: () => void) => {
    domCardListeners.add(listener);
    return () => {
      domCardListeners.delete(listener);
    };
  },
  /**
   * Dev tools: turn off the blurred-glass backdrops (on the browser and district signs,
   * or everywhere in Space) to see what they cost the compositor while the camera
   * moves. Each one makes the WebView redraw what lies under it on every moving frame.
   */
  getGlass: (): GlassMode => glass,
  cycleGlass: (): void => {
    if (!SPACE_DEV_TOOLS) return;
    glass = glass === "on" ? "signs-off" : glass === "signs-off" ? "off" : "on";
    const root = document.documentElement.classList;
    root.toggle("dev-space-glass-signs-off", glass === "signs-off");
    root.toggle("dev-space-glass-off", glass === "off");
    for (const listener of listeners) listener();
  },
  /** Dev tools: load Space images the old way (base64 over IPC) to compare timings. */
  getForceIpc: (): boolean => forceIpc,
  toggleForceIpc: (): void => {
    if (!SPACE_DEV_TOOLS) return;
    forceIpc = !forceIpc;
    for (const listener of listeners) listener();
  },
  getFrameStats: (): FrameStats | null => frameStats,
  /** Breakdown of frames over 50 ms in the last second (null where unsupported). */
  getLongFrames: (): LongFrameStats | null => longFrames,
  /**
   * One rendered frame: rAF time and the JS work it took. Summarised once a second;
   * gaps over 250 ms are idle time, not slow frames.
   */
  recordFrame: (time: number, workMs: number): void => {
    if (!SPACE_DEV_TOOLS) return;
    observeLongFrames();
    const w = window1s;
    if (!w.start) w.start = time;
    const gap = w.last ? time - w.last : 0;
    if (gap < 250) {
      w.worstGap = Math.max(w.worstGap, gap);
    } else if (gap) {
      // First frame after an idle stretch: start a fresh second, so the counts below are
      // per second of drawing and not everything since the camera last moved.
      w.start = time;
      w.frames = w.work = w.worstWork = w.worstGap = 0;
      perSecond.commits = perSecond.commitMs = perSecond.builds = perSecond.buildMs = perSecond.mountChanges = 0;
      perSecond.slotRenders = 0;
      for (const t of named.values()) t.n = t.ms = 0;
    }
    w.last = time;
    w.frames++;
    w.work += workMs;
    w.worstWork = Math.max(w.worstWork, workMs);
    if (time - w.start >= 1000) {
      frameStats = {
        fps: Math.round((w.frames * 1000) / (time - w.start)),
        avgWorkMs: Math.round((w.work / w.frames) * 10) / 10,
        worstWorkMs: Math.round(w.worstWork * 10) / 10,
        worstGapMs: Math.round(w.worstGap * 10) / 10,
        heapMb: heapMb(),
        split: {
          walls: round1(phases.walls / w.frames),
          scene: round1(phases.scene / w.frames),
          place: round1(phases.place / w.frames),
          mounts: round1(phases.mounts / w.frames),
        },
        react: { commits: perSecond.commits, ms: round1(perSecond.commitMs) },
        builds: { count: perSecond.builds, ms: round1(perSecond.buildMs) },
        mountChanges: perSecond.mountChanges,
        slotRenders: perSecond.slotRenders,
        named: formatNamed(),
      };
      phases.walls = phases.scene = phases.place = phases.mounts = 0;
      perSecond.commits = perSecond.commitMs = perSecond.builds = perSecond.buildMs = perSecond.mountChanges = 0;
      perSecond.slotRenders = 0;
      for (const t of named.values()) t.n = t.ms = 0;
      summariseLongFrames(time);
      w.start = time;
      w.frames = 0;
      w.work = 0;
      w.worstWork = 0;
      w.worstGap = 0;
      for (const listener of listeners) listener();
    }
  },
  /** A React commit inside Space (from a Profiler) and how long it rendered. */
  recordCommit: (ms: number): void => {
    if (!SPACE_DEV_TOOLS) return;
    perSecond.commits++;
    perSecond.commitMs += ms;
  },
  /** One rebuild of the Space world from live data. */
  recordBuild: (ms: number): void => {
    if (!SPACE_DEV_TOOLS) return;
    perSecond.builds++;
    perSecond.buildMs += ms;
  },
  /** Something named took this long (summed per second). */
  recordTiming: (name: string, ms: number): void => {
    if (!SPACE_DEV_TOOLS) return;
    let t = named.get(name);
    if (!t) named.set(name, (t = { n: 0, ms: 0 }));
    t.n++;
    t.ms += ms;
  },
  /** React rendered a mounted card slot. */
  recordSlotRender: (): void => {
    if (!SPACE_DEV_TOOLS) return;
    perSecond.slotRenders++;
  },
  /** The mounted-card set changed and was handed to React. */
  recordMountChange: (): void => {
    if (!SPACE_DEV_TOOLS) return;
    perSecond.mountChanges++;
  },
  /** Time spent in one part of the engine's frame (summed per second, shown per frame). */
  recordPhase: (phase: FramePhase, ms: number): void => {
    if (!SPACE_DEV_TOOLS) return;
    phases[phase] += ms;
  },
  recordDomeLoad: (timing: ImageLoadTiming): void => {
    if (!SPACE_DEV_TOOLS) return;
    lastDomeLoad = timing;
    for (const listener of listeners) listener();
  },
};
