import { describe, expect, it } from "vitest";
import { formatClock, msToNextMinute, sameMinute, startMinuteClock, type ClockTimers } from "../clock";

/** Fake timers on a fake clock: `advance` moves time and fires what is due, in order. */
function fakeTimers(start: Date) {
  let now = start.getTime();
  let nextId = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  const timers: ClockTimers = {
    now: () => new Date(now),
    setTimeout: (run, ms) => {
      const id = nextId++;
      pending.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return {
    timers,
    pending,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].run();
      }
      now = end;
    },
    /** Jump the clock without firing anything (the computer slept). */
    sleep(ms: number) {
      now += ms;
    },
  };
}

const at = (h: number, m: number, s = 0, ms = 0) => new Date(2026, 10, 26, h, m, s, ms);

describe("wall clock", () => {
  it("formats local time as HH:MM in 24 h", () => {
    expect(formatClock(at(19, 49), "en-GB")).toBe("19:49");
    expect(formatClock(at(7, 5), "en-GB")).toBe("07:05");
    expect(formatClock(at(0, 0), "en-GB")).toBe("00:00");
    // 24 h even where the locale usually says AM / PM.
    expect(formatClock(at(19, 49), "en-US")).toBe("19:49");
    expect(formatClock(at(23, 59, 59), "fr-FR")).toBe("23:59");
    // No locale: the system's; still hours and minutes only.
    expect(formatClock(at(19, 49))).toMatch(/19\D?49/);
  });

  it("knows how long to the next minute", () => {
    expect(msToNextMinute(at(19, 49, 0, 0))).toBe(60_000);
    expect(msToNextMinute(at(19, 49, 30, 0))).toBe(30_000);
    expect(msToNextMinute(at(19, 49, 59, 999))).toBe(1);
    expect(sameMinute(at(19, 49, 0), at(19, 49, 59, 999))).toBe(true);
    expect(sameMinute(at(19, 49, 59, 999), at(19, 50))).toBe(false);
  });

  it("ticks once at the start of every minute, with one timer at a time", () => {
    const fake = fakeTimers(at(19, 49, 40));
    const ticks: string[] = [];
    const stop = startMinuteClock((now) => ticks.push(formatClock(now, "en-GB")), null, fake.timers);
    expect(fake.pending.size).toBe(1);
    fake.advance(19_000);
    expect(ticks).toEqual([]); // 19:49:59
    fake.advance(1_100);
    expect(ticks).toEqual(["19:50"]);
    fake.advance(60_000 * 3);
    expect(ticks).toEqual(["19:50", "19:51", "19:52", "19:53"]);
    expect(fake.pending.size).toBe(1);
    stop();
    expect(fake.pending.size).toBe(0);
    fake.advance(120_000);
    expect(ticks).toHaveLength(4);
  });

  it("catches up after a late timer instead of drifting", () => {
    const fake = fakeTimers(at(10, 0, 30));
    const ticks: string[] = [];
    startMinuteClock((now) => ticks.push(formatClock(now, "en-GB")), null, fake.timers);
    fake.sleep(5 * 60_000); // 10:05:30, the timer did not fire while asleep
    fake.advance(1); // fires late
    expect(ticks).toEqual(["10:05"]);
    fake.advance(30_100); // the next one lands just after 10:06:00, not at 10:06:30
    expect(ticks).toEqual(["10:05", "10:06"]);
  });

  it("shows the new minute at once if it turned before the clock started", () => {
    const fake = fakeTimers(at(12, 0, 0, 5));
    const ticks: string[] = [];
    startMinuteClock((now) => ticks.push(formatClock(now, "en-GB")), at(11, 59, 59, 990), fake.timers);
    expect(ticks).toEqual(["12:00"]);
    const quiet: string[] = [];
    startMinuteClock((now) => quiet.push(formatClock(now, "en-GB")), at(12, 0, 0, 1), fake.timers);
    expect(quiet).toEqual([]);
  });
});
