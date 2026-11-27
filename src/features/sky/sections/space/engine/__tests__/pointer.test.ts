import { describe, expect, it } from "vitest";
import {
  DRAG_THRESHOLD_PX,
  INERTIA_FACTOR,
  MOVE_NOTCHES_PER_PX,
  SUPPRESS_CLICK_MS,
  createPointerMachine,
  type PointerActions,
  type PointerDownEvent,
  type PointerTarget,
} from "../input/pointer";

type Call = [keyof PointerActions, ...unknown[]];

/** Records every action; `pan` reports the camera moving 1 world unit per pixel. */
function recorder(options: { cardExists?: boolean } = {}) {
  const calls: Call[] = [];
  const record =
    <K extends keyof PointerActions>(name: K) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const actions: PointerActions = {
    focusStage: record("focusStage"),
    capture: record("capture"),
    setNavigating: record("setNavigating"),
    showPivot: record("showPivot"),
    startCardDrag: (...args) => {
      calls.push(["startCardDrag", ...args]);
      return options.cardExists ?? true;
    },
    dragCard: record("dragCard"),
    endCardDrag: record("endCardDrag"),
    pan: (from, to) => {
      calls.push(["pan", from, to]);
      return { dx: to.x - from.x, dz: to.y - from.y };
    },
    orbit: record("orbit"),
    moveAlong: record("moveAlong"),
    pinch: record("pinch"),
    inertia: record("inertia"),
    clickCard: record("clickCard"),
    tap: record("tap"),
    suppressClicks: record("suppressClicks"),
    changed: record("changed"),
    ended: record("ended"),
  };
  const names = () => calls.map(([name]) => name);
  const find = (name: keyof PointerActions) => calls.filter(([n]) => n === name).map(([, ...args]) => args);
  return { actions, calls, names, find };
}

const down = (
  changes: Partial<PointerDownEvent> = {},
  target: PointerTarget = { kind: "stage" },
): PointerDownEvent => ({
  id: 1,
  x: 100,
  y: 100,
  button: 0,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  target,
  time: 0,
  ...changes,
});
const move = (x: number, y: number, time: number, changes: { id?: number; ctrlKey?: boolean } = {}) => ({
  id: changes.id ?? 1,
  x,
  y,
  ctrlKey: changes.ctrlKey ?? false,
  metaKey: false,
  time,
});
const up = (x: number, y: number, time: number, changes: { id?: number; cancelled?: boolean } = {}) => ({
  id: changes.id ?? 1,
  x,
  y,
  cancelled: changes.cancelled ?? false,
  time,
});

describe("Space pointer: presses that start nothing", () => {
  it("ignores presses on HUD buttons, inputs and panels", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({}, { kind: "ui" }));
    expect(r.calls).toEqual([]);
    expect(m.state()).toBe("idle");
  });

  it("does not drag a card that no longer exists", () => {
    const r = recorder({ cardExists: false });
    const m = createPointerMachine(r.actions);
    m.down(down({}, { kind: "grip", cardId: "gone" }));
    expect(m.state()).toBe("idle");
    expect(r.find("capture")).toEqual([]);
  });
});

describe("Space pointer: left drag pans", () => {
  it("waits for 5 px, then pans and hands off inertia on a fast release", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down());
    expect(r.names().slice(0, 3)).toEqual(["focusStage", "capture", "setNavigating"]);
    expect(m.state()).toBe("pending");

    m.move(move(100 + DRAG_THRESHOLD_PX - 1, 100, 10));
    expect(r.find("pan")).toEqual([]);

    m.move(move(110, 100, 20));
    m.move(move(160, 100, 36));
    expect(m.state()).toBe("pan");
    expect(r.find("pan")).toHaveLength(2);

    m.up(up(160, 100, 50));
    const [[vx, vz]] = r.find("inertia") as [number, number][];
    expect(vx).toBeGreaterThan(0);
    expect(vz).toBe(0);
    expect(vx).toBeLessThan((50 / 0.016) * INERTIA_FACTOR + 1);
    expect(r.names().slice(-2)).toEqual(["setNavigating", "ended"]);
    expect(m.state()).toBe("idle");
  });

  it("no inertia after pausing before release, or on a slow drag", () => {
    const paused = recorder();
    const a = createPointerMachine(paused.actions);
    a.down(down());
    a.move(move(200, 100, 16));
    a.up(up(200, 100, 16 + 200));
    expect(paused.find("inertia")).toEqual([]);

    const slow = recorder();
    const b = createPointerMachine(slow.actions);
    b.down(down());
    b.move(move(106, 100, 1000));
    b.up(up(106, 100, 1010));
    expect(slow.find("inertia")).toEqual([]);
  });

  it("a press without movement is a tap on the stage", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down());
    m.move(move(102, 101, 5));
    m.up(up(102, 101, 9));
    expect(r.find("tap")).toEqual([[{ x: 102, y: 101 }]]);
  });

  it("a cancelled press is not a tap", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down());
    m.up(up(100, 100, 5, { cancelled: true }));
    expect(r.find("tap")).toEqual([]);
  });
});

describe("Space pointer: orbit and move", () => {
  it.each([
    ["right button", { button: 2 }],
    ["middle button", { button: 1 }],
    ["Shift", { shiftKey: true }],
    ["Alt", { altKey: true }],
  ])("%s drag orbits and shows the pivot", (_label, changes) => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down(changes));
    expect(r.find("showPivot")).toEqual([[true]]);
    m.move(move(120, 90, 16));
    expect(m.state()).toBe("orbit");
    expect(r.find("orbit")).toEqual([[20, -10, { x: 120, y: 90 }]]);
    m.up(up(120, 90, 30));
    expect(r.find("showPivot")).toEqual([[true], [false]]);
    expect(r.find("tap")).toEqual([]);
  });

  it("Ctrl drag moves along the ray from the press point, up = in", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({ ctrlKey: true }));
    m.move(move(100, 80, 16));
    expect(m.state()).toBe("move");
    const [[origin, notches]] = r.find("moveAlong") as [unknown, number][];
    expect(origin).toEqual({ x: 100, y: 100 });
    expect(notches).toBeCloseTo(20 * MOVE_NOTCHES_PER_PX);
  });

  it("Cmd drag moves too", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({ metaKey: true }));
    m.move(move(100, 120, 16));
    expect(m.state()).toBe("move");
  });
});

describe("Space pointer: cards", () => {
  it("the grip drags the card in 3D at once; Ctrl keeps it flat", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({}, { kind: "grip", cardId: "tab:1" }));
    expect(r.find("startCardDrag")).toEqual([["tab:1", "card", { x: 100, y: 100 }]]);
    expect(m.state()).toBe("cardDrag");
    m.move(move(101, 100, 10));
    m.move(move(140, 120, 20, { ctrlKey: true }));
    expect(r.find("dragCard")).toEqual([
      [{ x: 101, y: 100 }, { x: 100, y: 100 }, false],
      [{ x: 140, y: 120 }, { x: 100, y: 100 }, true],
    ]);
    m.up(up(140, 120, 30));
    expect(r.find("endCardDrag")).toHaveLength(1);
    expect(r.find("tap")).toEqual([]);
    expect(r.find("inertia")).toEqual([]);
  });

  it("the height handle lifts; Ctrl does not flatten a lift", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({}, { kind: "lift", cardId: "tab:2" }));
    expect(m.state()).toBe("lift");
    m.move(move(100, 60, 10, { ctrlKey: true }));
    expect(r.find("dragCard")).toEqual([[{ x: 100, y: 60 }, { x: 100, y: 100 }, false]]);
    m.up(up(100, 60, 20));
    expect(r.find("endCardDrag")).toHaveLength(1);
  });

  it("a click on a card's open area waits without capturing, then clicks the card", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({}, { kind: "cardOpen", cardId: "tab:3" }));
    expect(r.find("capture")).toEqual([]);
    m.up(up(100, 100, 50));
    expect(r.find("clickCard")).toEqual([["tab:3"]]);
    expect(r.find("tap")).toEqual([]);
  });

  it("a drag that starts on a card pans and swallows the card's click", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({}, { kind: "cardOpen", cardId: "tab:3" }));
    m.move(move(130, 100, 16));
    expect(r.find("capture")).toEqual([[1]]);
    expect(m.state()).toBe("pan");
    m.up(up(130, 100, 200));
    expect(r.find("suppressClicks")).toEqual([[SUPPRESS_CLICK_MS]]);
    expect(r.find("clickCard")).toEqual([]);
  });

  it("right-press on a card orbits instead of clicking it", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({ button: 2 }, { kind: "cardOpen", cardId: "tab:3" }));
    m.up(up(100, 100, 10));
    expect(r.find("clickCard")).toEqual([]);
  });
});

describe("Space pointer: two fingers", () => {
  it("a second pointer switches to pinch and drops the drag", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({ id: 1, x: 100, y: 100 }));
    m.down(down({ id: 2, x: 300, y: 100 }));
    expect(m.state()).toBe("pinch");
    m.move(move(80, 100, 16, { id: 1 }));
    const [[from, to]] = r.find("pinch") as [{ distance: number }, { distance: number; x: number }][];
    expect(from.distance).toBe(200);
    expect(to.distance).toBe(220);
    expect(to.x).toBe(190);

    m.up(up(80, 100, 30, { id: 2 }));
    expect(m.state()).toBe("idle");
    m.move(move(60, 100, 40, { id: 1 }));
    expect(r.find("pinch")).toHaveLength(1);
    expect(r.find("pan")).toEqual([]);
  });
});

describe("Space pointer: blur", () => {
  it("reset drops any gesture without clicking or adding inertia", () => {
    const r = recorder();
    const m = createPointerMachine(r.actions);
    m.down(down({ button: 2 }));
    m.move(move(150, 100, 16));
    m.reset();
    expect(m.state()).toBe("idle");
    m.up(up(150, 100, 20));
    expect(r.find("tap")).toEqual([]);
    expect(r.find("inertia")).toEqual([]);
    const pivots = r.find("showPivot");
    expect(pivots[pivots.length - 1]).toEqual([false]);
  });
});
