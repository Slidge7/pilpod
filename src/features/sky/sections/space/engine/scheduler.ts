/**
 * The one place in Space that calls `requestAnimationFrame`.
 *
 * Nothing draws unless something asks. Two kinds of request:
 * - "motion": the camera, a drag, a key held, input or new data. Runs at the
 *   display rate.
 * - "ambient": decoration that keeps moving on its own (the playing pulse and
 *   sonar). Capped by `setAmbientFps`, so it never runs at the display rate.
 *
 * Requests made in the same tick share one frame. While frozen nothing runs;
 * requests made meanwhile give one frame when it thaws, so the screen is
 * current the moment it is seen again.
 */

export type FrameKind = "motion" | "ambient";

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
  let wantsMotion = false;
  let wantsAmbient = false;
  let frozen = false;
  let disposed = false;
  let ambientFps = 30;
  let lastFrameAt = Number.NEGATIVE_INFINITY;
  let frames = 0;

  const cancelTimer = () => {
    if (timerId) clock.clearTimeout(timerId);
    timerId = 0;
  };

  const run = (time: number) => {
    rafId = 0;
    if (frozen || disposed) return;
    cancelTimer();
    wantsMotion = false;
    wantsAmbient = false;
    lastFrameAt = clock.now();
    frames += 1;
    onFrame(time);
  };

  const startFrame = () => {
    if (!rafId) rafId = clock.requestAnimationFrame(run);
  };

  const schedule = () => {
    if (frozen || disposed || rafId) return;
    if (wantsMotion) {
      cancelTimer();
      startFrame();
      return;
    }
    if (!wantsAmbient || timerId) return;
    const wait = lastFrameAt + 1000 / ambientFps - clock.now();
    if (wait <= 1) {
      startFrame();
      return;
    }
    timerId = clock.setTimeout(() => {
      timerId = 0;
      startFrame();
    }, wait);
  };

  return {
    requestFrame(kind = "motion") {
      if (disposed) return;
      if (kind === "motion") wantsMotion = true;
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
