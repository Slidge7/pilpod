import { describe, expect, it, vi } from "vitest";
import { createFrameScheduler } from "../scheduler";
import { AMBIENT_FPS, createPowerController, derivePowerMode, type PowerInputs } from "../power";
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

  it("never runs ambient animation above 20 fps in background", () => {
    const fake = createFakeClock(1000 / 144);
    const scheduler = createFrameScheduler(() => scheduler.requestFrame("ambient"), fake.clock);
    const power = createPowerController(inputs({ focused: false }));
    scheduler.setAmbientFps(AMBIENT_FPS[power.mode()]);
    scheduler.requestFrame("ambient");
    fake.advance(10_000);
    expect(scheduler.frameCount() / 10).toBeLessThanOrEqual(20);
  });
});
