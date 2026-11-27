import { describe, expect, it, vi } from "vitest";
import { createFrameScheduler } from "../scheduler";
import {
  AMBIENT_FPS,
  createPowerController,
  derivePowerMode,
  orbitFpsForMode,
  type PowerInputs,
} from "../power";
import { createFakeClock } from "./fakeClock";

const inputs = (changes: Partial<PowerInputs> = {}): PowerInputs => ({
  dormant: false,
  sectionActive: true,
  focused: true,
  moving: false,
  ...changes,
});

describe("Space power mode", () => {
  it("is frozen when Sky is minimised or another section is open, whatever else is true", () => {
    expect(derivePowerMode(inputs({ dormant: true, moving: true }))).toBe("frozen");
    expect(derivePowerMode(inputs({ sectionActive: false, focused: true }))).toBe("frozen");
  });

  it("is background when visible but not focused, even while moving", () => {
    expect(derivePowerMode(inputs({ focused: false }))).toBe("background");
    expect(derivePowerMode(inputs({ focused: false, moving: true }))).toBe("background");
  });

  it("is active while moving and idle at rest when focused", () => {
    expect(derivePowerMode(inputs({ moving: true }))).toBe("active");
    expect(derivePowerMode(inputs())).toBe("idle");
  });

  it("notifies on each real change only", () => {
    const power = createPowerController(inputs());
    const seen = vi.fn();
    power.subscribe(seen);
    power.update({ moving: true });
    power.update({ moving: true });
    power.update({ focused: false });
    power.update({ dormant: true });
    power.update({ dormant: false, focused: true, moving: false });
    expect(seen.mock.calls.map(([mode]) => mode)).toEqual(["active", "background", "frozen", "idle"]);
  });

  it("never runs ambient animation above 8 fps in background or 10 fps when focused", () => {
    const fakeBg = createFakeClock(1000 / 144);
    const bgScheduler = createFrameScheduler(() => bgScheduler.requestFrame("ambient"), fakeBg.clock);
    const bgPower = createPowerController(inputs({ focused: false }));
    bgScheduler.setAmbientFps(AMBIENT_FPS[bgPower.mode()]);
    bgScheduler.requestFrame("ambient");
    fakeBg.advance(10_000);
    expect(bgScheduler.frameCount() / 10).toBeLessThanOrEqual(8);
    expect(bgScheduler.frameCount() / 10).toBeGreaterThan(5);

    const fakeIdle = createFakeClock(1000 / 144);
    const idleScheduler = createFrameScheduler(() => idleScheduler.requestFrame("ambient"), fakeIdle.clock);
    const idlePower = createPowerController(inputs({ focused: true }));
    idleScheduler.setAmbientFps(AMBIENT_FPS[idlePower.mode()]);
    idleScheduler.requestFrame("ambient");
    fakeIdle.advance(10_000);
    expect(idleScheduler.frameCount() / 10).toBeLessThanOrEqual(10);
    expect(idleScheduler.frameCount() / 10).toBeGreaterThan(7);
  });

  it("maps background orbit policy cleanly across power modes", () => {
    expect(orbitFpsForMode("active", "pause", 15)).toBeNull();
    expect(orbitFpsForMode("idle", "throttle", 15)).toBeNull();
    expect(orbitFpsForMode("frozen", "full", 20)).toBe(0);
    expect(orbitFpsForMode("background", "full", 20)).toBeNull();
    expect(orbitFpsForMode("background", "throttle", 18)).toBe(18);
    expect(orbitFpsForMode("background", "pause", 20)).toBe(0);
  });
});
