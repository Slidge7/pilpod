import type { FrameClock } from "../scheduler";

/** A manual clock: frames and timers run only when the test advances time. */
export function createFakeClock(frameMs = 1000 / 60) {
  let now = 0;
  let nextId = 1;
  const frames = new Map<number, (time: number) => void>();
  const timers = new Map<number, { at: number; callback: () => void }>();

  const clock: FrameClock = {
    now: () => now,
    requestAnimationFrame(callback) {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    setTimeout(callback, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };

  /** Advance by one display refresh: due timers fire, then pending frames run. */
  const tick = () => {
    now += frameMs;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
    const due = [...frames];
    frames.clear();
    for (const [, callback] of due) callback(now);
  };

  const advance = (ms: number) => {
    const end = now + ms;
    while (now + frameMs <= end + 1e-9) tick();
  };

  return { clock, tick, advance, pendingFrames: () => frames.size, pendingTimers: () => timers.size };
}
