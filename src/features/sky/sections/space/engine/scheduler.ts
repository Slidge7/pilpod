/**
 * The one place in Space that calls `requestAnimationFrame`.
 *
 * Nothing draws unless something asks. Three kinds of request:
 * - "motion": interactive input (drag, wheel, held keys, card easing, new data).
 *   Runs at the display rate.
 * - "orbit": passive continuous auto-circling. Runs at the display rate when
 *   `orbitFps` is null, capped at `orbitFps` when positive, or paused when 0.
 * - "ambient": decoration that keeps moving on its own (the playing pulse and
 *   sonar). Capped by `setAmbientFps`, so it never runs at the display rate.
 *
 * Requests made in the same tick share one frame. While frozen nothing runs;
 * requests made meanwhile give one frame when it thaws, so the screen is
 * current the moment it is seen again.
 */

export type FrameKind = "motion" | "orbit" | "ambient";

export type FrameClock = {
  now: () => number;
  requestAnimationFrame: (callback: (time: number) => void) => number;
  cancelAnimationFrame: (id: number) => void;
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
};

export type FrameScheduler = {
  requestFrame: (kind?: FrameKind) => void;
  setFrozen: (frozen: boolean) => void;
  setOrbitFps: (fps: number | null) => void;
  setAmbientFps: (fps: number) => void;
  dispose: () => void;
  /** Frames drawn so far. For tests and diagnostics. */
  frameCount: () => number;
};

export const browserFrameClock: FrameClock = {
  now: () => performance.now(),
  requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
  cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

export function createFrameScheduler(
  onFrame: (time: number) => void,
  clock: FrameClock = browserFrameClock,
): FrameScheduler {
  let rafId = 0;
  let timerId = 0;
  let timerFps = 0;
  let wantsMotion = false;
  let wantsOrbit = false;
  let wantsAmbient = false;
  let frozen = false;
  let disposed = false;
  let orbitFps: number | null = null;
  let ambientFps = 30;
  let lastFrameAt = Number.NEGATIVE_INFINITY;
  let frames = 0;

  const cancelTimer = () => {
    if (timerId) clock.clearTimeout(timerId);
    timerId = 0;
    timerFps = 0;
  };

  const run = (time: number) => {
    rafId = 0;
    if (frozen || disposed) return;
    cancelTimer();
    wantsMotion = false;
    wantsOrbit = false;
    wantsAmbient = false;
    lastFrameAt = clock.now();
    frames += 1;
    onFrame(time);
  };

  const startFrame = () => {
    if (!rafId) rafId = clock.requestAnimationFrame(run);
  };

  const scheduleCapped = (fps: number) => {
    if (timerId && timerFps >= fps) return;
    if (timerId) cancelTimer();
    const wait = lastFrameAt + 1000 / fps - clock.now();
    if (wait <= 1) {
      startFrame();
      return;
    }
    timerFps = fps;
    timerId = clock.setTimeout(() => {
      timerId = 0;
      timerFps = 0;
      startFrame();
    }, wait);
  };

  const schedule = () => {
    if (frozen || disposed || rafId) return;
    if (wantsMotion || (wantsOrbit && orbitFps === null)) {
      cancelTimer();
      startFrame();
      return;
    }
    let targetFps = 0;
    if (wantsOrbit && orbitFps !== null && orbitFps > 0) targetFps = Math.max(targetFps, orbitFps);
    if (wantsAmbient) targetFps = Math.max(targetFps, ambientFps);
    if (targetFps <= 0) {
      cancelTimer();
      return;
    }
    scheduleCapped(targetFps);
  };

  return {
    requestFrame(kind = "motion") {
      if (disposed) return;
      if (kind === "motion") wantsMotion = true;
      else if (kind === "orbit") wantsOrbit = true;
      else wantsAmbient = true;
      schedule();
    },
    setFrozen(next) {
      if (disposed || next === frozen) return;
      frozen = next;
      if (frozen) {
        if (rafId) clock.cancelAnimationFrame(rafId);
        rafId = 0;
        cancelTimer();
        return;
      }
      // Back in view: draw the current state once, whatever was asked meanwhile.
      wantsMotion = true;
      schedule();
    },
    setOrbitFps(fps) {
      if (disposed) return;
      const next = fps === null ? null : Math.max(0, fps);
      if (next === orbitFps) return;
      orbitFps = next;
      if (wantsOrbit && !frozen && !rafId) {
        cancelTimer();
        schedule();
      }
    },
    setAmbientFps(fps) {
      ambientFps = Math.max(1, fps);
    },
    dispose() {
      disposed = true;
      if (rafId) clock.cancelAnimationFrame(rafId);
      rafId = 0;
      cancelTimer();
    },
    frameCount: () => frames,
  };
}
