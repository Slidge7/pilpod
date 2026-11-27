import { describe, expect, it } from "vitest";
import { createFrameScheduler } from "../scheduler";
import { createFakeClock } from "./fakeClock";

describe("Space frame scheduler", () => {
  it("draws nothing at rest", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => {}, fake.clock);
    fake.advance(5000);
    expect(scheduler.frameCount()).toBe(0);
    expect(fake.pendingFrames()).toBe(0);
  });

  it("draws one frame per change, however many systems ask in the same tick", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => {}, fake.clock);
    scheduler.requestFrame();
    scheduler.requestFrame();
    scheduler.requestFrame("ambient");
    fake.advance(1000);
    expect(scheduler.frameCount()).toBe(1);

    scheduler.requestFrame();
    fake.advance(1000);
    expect(scheduler.frameCount()).toBe(2);
  });

  it("runs motion at the display rate while it keeps asking", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => scheduler.requestFrame("motion"), fake.clock);
    scheduler.requestFrame();
    fake.advance(1000);
    expect(scheduler.frameCount()).toBeGreaterThanOrEqual(59);
  });

  it.each([20, 30])("caps ambient animation at %i fps", (fps) => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => scheduler.requestFrame("ambient"), fake.clock);
    scheduler.setAmbientFps(fps);
    scheduler.requestFrame("ambient");
    fake.advance(10_000);
    const perSecond = scheduler.frameCount() / 10;
    expect(perSecond).toBeLessThanOrEqual(fps);
    expect(perSecond).toBeGreaterThan(fps * 0.7);
  });

  it("lets a motion request cut short an ambient wait", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => {}, fake.clock);
    scheduler.setAmbientFps(1);
    scheduler.requestFrame("ambient");
    fake.tick();
    expect(scheduler.frameCount()).toBe(1);
    scheduler.requestFrame("ambient");
    fake.tick();
    expect(scheduler.frameCount()).toBe(1);
    scheduler.requestFrame("motion");
    fake.tick();
    expect(scheduler.frameCount()).toBe(2);
  });

  it("draws nothing while frozen, then one frame on thaw", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => scheduler.requestFrame("motion"), fake.clock);
    scheduler.requestFrame();
    fake.tick();
    scheduler.setFrozen(true);
    const before = scheduler.frameCount();
    scheduler.requestFrame();
    scheduler.requestFrame("ambient");
    fake.advance(5000);
    expect(scheduler.frameCount()).toBe(before);

    scheduler.setFrozen(false);
    fake.tick();
    expect(scheduler.frameCount()).toBe(before + 1);
  });

  it("thaws with a frame even when nothing was asked while frozen", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => {}, fake.clock);
    scheduler.setFrozen(true);
    scheduler.setFrozen(false);
    fake.advance(1000);
    expect(scheduler.frameCount()).toBe(1);
  });

  it("stops cleanly on dispose", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => scheduler.requestFrame(), fake.clock);
    scheduler.requestFrame();
    fake.tick();
    scheduler.dispose();
    const before = scheduler.frameCount();
    scheduler.requestFrame();
    fake.advance(1000);
    expect(scheduler.frameCount()).toBe(before);
    expect(fake.pendingFrames()).toBe(0);
    expect(fake.pendingTimers()).toBe(0);
  });

  it("runs orbit at display rate when uncapped, throttles when capped, and pauses/resumes cleanly", () => {
    const fake = createFakeClock();
    const scheduler = createFrameScheduler(() => scheduler.requestFrame("orbit"), fake.clock);
    scheduler.requestFrame("orbit");
    fake.advance(1000);
    expect(scheduler.frameCount()).toBeGreaterThanOrEqual(59);

    // Throttle to 20 fps.
    const beforeThrottle = scheduler.frameCount();
    scheduler.setOrbitFps(20);
    fake.advance(5000);
    const throttledRate = (scheduler.frameCount() - beforeThrottle) / 5;
    expect(throttledRate).toBeLessThanOrEqual(20);
    expect(throttledRate).toBeGreaterThan(14);

    // Pause orbit (0 fps): no more orbit frames until resumed.
    scheduler.setOrbitFps(0);
    fake.tick(); // flush any in-flight rAF
    const beforePause = scheduler.frameCount();
    fake.advance(5000);
    expect(scheduler.frameCount()).toBe(beforePause);

    // Interactive motion still cuts through while orbit is paused.
    scheduler.requestFrame("motion");
    fake.tick();
    expect(scheduler.frameCount()).toBe(beforePause + 1);

    // Resume uncapped orbit.
    const beforeResume = scheduler.frameCount();
    scheduler.setOrbitFps(null);
    fake.advance(1000);
    expect(scheduler.frameCount() - beforeResume).toBeGreaterThanOrEqual(59);
  });
});
