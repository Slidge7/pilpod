import { describe, expect, it } from "vitest";
import { DEFAULT_TARGET_Y, SpaceCamera } from "../../lib/camera";
import { FLY_KEYS, KEY_ZOOM_NOTCHES, applyFlight, routeStageKey, type StageKeyEvent } from "../input/keyboard";

const key = (k: string, changes: Partial<StageKeyEvent> = {}): StageKeyEvent => ({
  key: k,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  onStage: true,
  inField: false,
  onButton: false,
  ...changes,
});

describe("Space stage keys", () => {
  it("Tab / Shift+Tab step cards only from the stage itself", () => {
    expect(routeStageKey(key("Tab"))).toEqual({ type: "step", dir: 1 });
    expect(routeStageKey(key("Tab", { shiftKey: true }))).toEqual({ type: "step", dir: -1 });
    expect(routeStageKey(key("Tab", { onStage: false, onButton: true }))).toBeNull();
  });

  it("Space toggles circling, unless a button has focus", () => {
    expect(routeStageKey(key(" "))).toEqual({ type: "toggleOrbit" });
    expect(routeStageKey(key(" ", { onButton: true }))).toBeNull();
  });

  it("1-9 pick browsers; 0 and Home show everything", () => {
    expect(routeStageKey(key("1"))).toEqual({ type: "hotkey", index: 0 });
    expect(routeStageKey(key("9"))).toEqual({ type: "hotkey", index: 8 });
    expect(routeStageKey(key("0"))).toEqual({ type: "resetAll" });
    expect(routeStageKey(key("Home"))).toEqual({ type: "resetAll" });
    expect(routeStageKey(key("3", { onButton: true }))).toBeNull();
    expect(routeStageKey(key("0", { onButton: true }))).toBeNull();
  });

  it("+ / = move in and − moves out, even from a button", () => {
    expect(routeStageKey(key("+"))).toEqual({ type: "zoom", notches: KEY_ZOOM_NOTCHES });
    expect(routeStageKey(key("="))).toEqual({ type: "zoom", notches: KEY_ZOOM_NOTCHES });
    expect(routeStageKey(key("-", { onButton: true }))).toEqual({ type: "zoom", notches: -KEY_ZOOM_NOTCHES });
  });

  it("Escape on the stage only cancels the gesture", () => {
    expect(routeStageKey(key("Escape"))).toEqual({ type: "cancelGesture" });
    expect(routeStageKey(key("Escape", { onButton: true }))).toEqual({ type: "cancelGesture" });
  });

  it.each([...FLY_KEYS])("%s is a flight key, not while a button has focus", (k) => {
    expect(routeStageKey(key(k === "shift" ? "Shift" : k))).toEqual({ type: "fly", key: k });
    expect(routeStageKey(key(k, { onButton: true }))).toBeNull();
  });

  it("ignores typing in fields, modified keys and anything else", () => {
    expect(routeStageKey(key("w", { inField: true }))).toBeNull();
    expect(routeStageKey(key("w", { ctrlKey: true }))).toBeNull();
    expect(routeStageKey(key("1", { altKey: true }))).toBeNull();
    expect(routeStageKey(key("Tab", { metaKey: true }))).toBeNull();
    expect(routeStageKey(key("x"))).toBeNull();
    expect(routeStageKey(key("F5"))).toBeNull();
  });
});

describe("Space keyboard flight", () => {
  const camera = () => {
    const cam = new SpaceCamera();
    cam.resize(1200, 800);
    cam.goal = { ...cam.goal, x: 0, z: 0, yaw: 0, pitch: 0.6, distance: 2000 };
    return cam;
  };

  it("does nothing with no keys held", () => {
    const cam = camera();
    const before = { ...cam.goal };
    expect(applyFlight(cam, new Set(), 1 / 60)).toBe(false);
    expect(cam.goal).toEqual(before);
  });

  it("W flies forward (−z at yaw 0) on the card plane and stops circling", () => {
    const cam = camera();
    cam.startAerialOrbit({ minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, { instant: true });
    cam.goal.yaw = 0;
    const z = cam.goal.z;
    expect(applyFlight(cam, new Set(["w"]), 0.1)).toBe(true);
    expect(cam.goal.z).toBeLessThan(z);
    expect(cam.goal.y).toBe(DEFAULT_TARGET_Y);
    expect(cam.orbitActive).toBe(false);
  });

  it("arrows match WASD and Shift boosts", () => {
    const a = camera();
    const b = camera();
    applyFlight(a, new Set(["d"]), 0.1);
    applyFlight(b, new Set(["arrowright"]), 0.1);
    expect(b.goal.x).toBeCloseTo(a.goal.x);
    const boosted = camera();
    applyFlight(boosted, new Set(["d", "shift"]), 0.1);
    expect(boosted.goal.x).toBeCloseTo(a.goal.x * 2.1);
  });

  it("Q / E turn and R / F tilt", () => {
    const cam = camera();
    applyFlight(cam, new Set(["e"]), 0.5);
    expect(cam.goal.yaw).toBeGreaterThan(0);
    applyFlight(cam, new Set(["q"]), 1);
    expect(cam.goal.yaw).toBeLessThan(0);
    const pitch = cam.goal.pitch;
    applyFlight(cam, new Set(["r"]), 0.2);
    expect(cam.goal.pitch).toBeGreaterThan(pitch);
    applyFlight(cam, new Set(["f"]), 0.4);
    expect(cam.goal.pitch).toBeLessThan(pitch);
  });

  it("opposite keys cancel out", () => {
    const cam = camera();
    expect(applyFlight(cam, new Set(["w", "s", "a", "d"]), 0.1)).toBe(false);
  });
});
