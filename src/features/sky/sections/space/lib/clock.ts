/**
 * The wall clock (SPACE-103): local time as HH:MM, ticking once a minute on a timer
 * aligned to the minute. No frames and no animation callbacks: the engine draws the wall
 * panel only on frames it draws anyway, and a new minute only changes text in the DOM.
 */

const formats = new Map<string, Intl.DateTimeFormat>();

/** "19:49": hours and minutes in 24 h, with the system locale's digits and separator. */
export function formatClock(date: Date, locale?: string): string {
  const key = locale ?? "";
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formats.set(key, format);
  }
  return format.format(date);
}

/** Milliseconds from `date` to the start of the next local minute (always > 0). */
export function msToNextMinute(date: Date): number {
  return 60_000 - (date.getSeconds() * 1000 + date.getMilliseconds());
}

export type ClockTimers = {
  now: () => Date;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const browserTimers: ClockTimers = {
  now: () => new Date(),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Same local minute (and hour and day). */
export function sameMinute(a: Date, b: Date): boolean {
  return Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);
}

/**
 * Call `onMinute` at the start of every minute until the returned stop runs. Each wait is
 * measured again from the clock, so a late timer (sleep, a busy main thread) catches up
 * on the next minute instead of drifting. `shown` is the time already on screen: if its
 * minute has passed by the time the clock starts, `onMinute` runs at once.
 */
export function startMinuteClock(
  onMinute: (now: Date) => void,
  shown: Date | null = null,
  timers: ClockTimers = browserTimers,
): () => void {
  let handle: unknown = null;
  let stopped = false;
  const schedule = () => {
    // A few ms past the boundary, so the new minute has really begun.
    handle = timers.setTimeout(tick, msToNextMinute(timers.now()) + 20);
  };
  const tick = () => {
    if (stopped) return;
    onMinute(timers.now());
    schedule();
  };
  const start = timers.now();
  if (shown && !sameMinute(shown, start)) onMinute(start);
  schedule();
  return () => {
    stopped = true;
    if (handle !== null) timers.clearTimeout(handle);
    handle = null;
  };
}
