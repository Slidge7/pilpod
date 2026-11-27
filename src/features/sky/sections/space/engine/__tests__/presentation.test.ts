import { describe, expect, it } from "vitest";
import { CARD_HEIGHT, CARD_WIDTH } from "../../lib/layout";
import {
  PRESENT_MARGIN,
  PRESENT_SECONDS,
  easeInOut,
  lerpRect,
  presentationBox,
  stepPresentation,
  type Presentation,
} from "../motion/presentation";

describe("presentation", () => {
  it("the box keeps the card's proportions, fits between the HUD margins and is centred", () => {
    const box = presentationBox(1200, 800);
    expect(box.width / box.height).toBeCloseTo(CARD_WIDTH / CARD_HEIGHT, 6);
    expect(box.y).toBeGreaterThanOrEqual(PRESENT_MARGIN.top - 1e-9);
    expect(box.y + box.height).toBeLessThanOrEqual(800 - PRESENT_MARGIN.bottom + 1e-9);
    expect(box.x + box.width / 2).toBeCloseTo(600, 6);
    // Height-bound on a wide stage, width-bound on a narrow one.
    expect(box.height).toBeCloseTo(800 - PRESENT_MARGIN.top - PRESENT_MARGIN.bottom, 6);
    const narrow = presentationBox(500, 900);
    expect(narrow.width).toBeCloseTo(500 - PRESENT_MARGIN.side * 2, 6);
  });

  it("steps linearly to its goal in PRESENT_SECONDS, or at once with reduced motion", () => {
    const p: Presentation = { cardId: "tab:1", progress: 0, goal: 1, settled: false };
    let frames = 0;
    while (stepPresentation(p, 1 / 60, false)) frames++;
    expect(p.progress).toBe(1);
    expect(Math.abs(frames + 1 - PRESENT_SECONDS * 60)).toBeLessThanOrEqual(1);

    p.goal = 0;
    expect(stepPresentation(p, 1 / 60, true)).toBe(false);
    expect(p.progress).toBe(0);
  });

  it("eases in and out, and interpolates boxes", () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBe(0.5);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.25)).toBeLessThan(0.25);
    const a = { x: 0, y: 0, width: 100, height: 100 };
    const b = { x: 100, y: 50, width: 300, height: 200 };
    expect(lerpRect(a, b, 0.5)).toEqual({ x: 50, y: 25, width: 200, height: 150 });
  });
});
