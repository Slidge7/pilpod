import { describe, expect, it } from "vitest";
import { isSpaceEscape, nextEscapeStep, type EscapeKeyEvent, type EscapeState } from "../escape";

const state = (changes: Partial<EscapeState> = {}): EscapeState => ({
  search: false,
  focusedCard: false,
  selection: false,
  orbiting: false,
  ...changes,
});

const key = (changes: Partial<EscapeKeyEvent> = {}): EscapeKeyEvent => ({
  key: "Escape",
  defaultPrevented: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  inOtherField: false,
  ...changes,
});

describe("Space Escape", () => {
  it("does nothing when there is nothing to undo", () => {
    expect(nextEscapeStep(state())).toBeNull();
  });

  it("steps back one level per press: search, focus, selection, circling", () => {
    let s = state({ search: true, focusedCard: true, selection: true, orbiting: true });
    const steps: string[] = [];
    for (let step = nextEscapeStep(s); step; step = nextEscapeStep(s)) {
      steps.push(step);
      if (step === "clear-search") s = { ...s, search: false };
      if (step === "clear-focus") s = { ...s, focusedCard: false };
      if (step === "clear-selection") s = { ...s, selection: false };
      if (step === "stop-orbit") s = { ...s, orbiting: false };
    }
    expect(steps).toEqual(["clear-search", "clear-focus", "clear-selection", "stop-orbit"]);
  });

  it("skips levels that are not active", () => {
    expect(nextEscapeStep(state({ selection: true, orbiting: true }))).toBe("clear-selection");
    expect(nextEscapeStep(state({ orbiting: true }))).toBe("stop-orbit");
    expect(nextEscapeStep(state({ focusedCard: true, orbiting: true }))).toBe("clear-focus");
  });

  it("acts on a plain Escape from the stage, the HUD, the search box or nothing", () => {
    expect(isSpaceEscape(key())).toBe(true);
  });

  it("leaves Escape to other fields, handled events and modified presses", () => {
    expect(isSpaceEscape(key({ inOtherField: true }))).toBe(false);
    expect(isSpaceEscape(key({ defaultPrevented: true }))).toBe(false);
    expect(isSpaceEscape(key({ ctrlKey: true }))).toBe(false);
    expect(isSpaceEscape(key({ altKey: true }))).toBe(false);
    expect(isSpaceEscape(key({ key: "Enter" }))).toBe(false);
  });
});
