/**
 * Pointer input for the Space stage as a state machine.
 *
 * It decides what a press, a move and a release mean: pan, orbit, move along the
 * ray, a card's 3D drag or height drag, a two-finger pinch, or a click. Geometry
 * (camera, card positions) is not its business: it calls `PointerActions`, which
 * the engine implements and tests replace with a recorder.
 *
 * States: idle → pending (pressed, not yet moved 5 px) → pan | orbit | move |
 * cardDrag | lift, and pinch while two pointers are down.
 */

export type ScreenPoint = { x: number; y: number };

/** What the press landed on. The engine classifies the DOM target. */
export type PointerTarget =
  | { kind: "stage" }
  | { kind: "ui" }
  | { kind: "grip"; cardId: string }
  | { kind: "lift"; cardId: string }
  | { kind: "cardOpen"; cardId: string };

export type PointerDownEvent = ScreenPoint & {
  id: number;
  /** 0 left, 1 middle, 2 right. */
  button: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  target: PointerTarget;
  time: number;
};

export type PointerMoveEvent = ScreenPoint & { id: number; ctrlKey: boolean; metaKey: boolean; time: number };

export type PointerUpEvent = ScreenPoint & { id: number; cancelled: boolean; time: number };

export type Pinch = ScreenPoint & { distance: number };

export type PointerActions = {
  /** Give the stage keyboard focus (so WASD works after a click). */
  focusStage: () => void;
  capture: (pointerId: number) => void;
  /** Stage cursor and styling while a gesture runs. */
  setNavigating: (on: boolean) => void;
  showPivot: (on: boolean) => void;
  /** Begin dragging a card's grip ("card") or height handle ("lift"). False when the card is gone. */
  startCardDrag: (cardId: string, mode: "card" | "lift", at: ScreenPoint) => boolean;
  /** `flat`: Ctrl/Cmd held, keep the card's height. */
  dragCard: (at: ScreenPoint, start: ScreenPoint, flat: boolean) => void;
  endCardDrag: () => void;
  /** Pan the floor from one screen point to another; returns how far the camera target moved. */
  pan: (from: ScreenPoint, to: ScreenPoint) => { dx: number; dz: number };
  orbit: (dx: number, dy: number, at: ScreenPoint) => void;
  /** Move along the ray under `origin`; positive notches move in. */
  moveAlong: (origin: ScreenPoint, notches: number, at: ScreenPoint) => void;
  pinch: (from: Pinch, to: Pinch) => void;
  /** Hand the pan's release velocity (world units per second) to the camera. */
  inertia: (vx: number, vz: number) => void;
  /** A click on a card's open area that did not drag. */
  clickCard: (cardId: string) => void;
  /** A click on the stage that did not drag (card hit-test or clear selection). */
  tap: (at: ScreenPoint) => void;
  /** Swallow the browser click that follows a drag that started on a card. */
  suppressClicks: (ms: number) => void;
  /** Something moved: redraw and report orbit state. */
  changed: () => void;
  /** A gesture finished: persist the camera, redraw. */
  ended: () => void;
};

export type PointerState = "idle" | "pending" | "pan" | "orbit" | "move" | "cardDrag" | "lift" | "pinch";

type DragMode = "pan" | "orbit" | "move" | "card" | "lift";

type Drag = {
  id: number;
  mode: DragMode;
  start: ScreenPoint;
  last: ScreenPoint;
  moved: boolean;
  captured: boolean;
  /** Set when the press began on a card's open area: a click opens / focuses it. */
  cardOpenId?: string;
  lastMoveTime: number;
  velX: number;
  velZ: number;
};

/** A press must travel this far (px) before it counts as a drag. */
export const DRAG_THRESHOLD_PX = 5;
/** How long the click after a card-started drag is swallowed. */
export const SUPPRESS_CLICK_MS = 260;
/** Inertia only when the last move was this recent (ms)... */
export const INERTIA_MAX_IDLE_MS = 85;
/** ...and the pan was at least this fast (world units / s). */
export const INERTIA_MIN_SPEED = 90;
export const INERTIA_FACTOR = 0.42;
/** Ctrl+drag: notches of movement per pixel dragged upward. */
export const MOVE_NOTCHES_PER_PX = 0.025;

export type PointerMachine = {
  down: (event: PointerDownEvent) => void;
  move: (event: PointerMoveEvent) => void;
  up: (event: PointerUpEvent) => void;
  /** Window blur or stage blur: drop every gesture without side effects. */
  reset: () => void;
  state: () => PointerState;
};

export function createPointerMachine(actions: PointerActions): PointerMachine {
  const pointers = new Map<number, ScreenPoint>();
  let pinch: Pinch | null = null;
  let drag: Drag | null = null;

  const measurePinch = (): Pinch => {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  const begin = (event: PointerDownEvent, mode: DragMode, captured: boolean, cardOpenId?: string) => {
    const at = { x: event.x, y: event.y };
    drag = {
      id: event.id,
      mode,
      start: at,
      last: at,
      moved: mode === "card" || mode === "lift",
      captured,
      cardOpenId,
      lastMoveTime: event.time,
      velX: 0,
      velZ: 0,
    };
    if (!captured) return;
    actions.capture(event.id);
    actions.setNavigating(true);
  };

  return {
    down(event) {
      const { target } = event;
      if (target.kind === "ui") return;
      actions.focusStage();
      pointers.set(event.id, { x: event.x, y: event.y });

      if (pointers.size === 2) {
        pinch = measurePinch();
        drag = null;
        actions.capture(event.id);
        return;
      }

      if (target.kind === "lift" || target.kind === "grip") {
        const mode = target.kind === "lift" ? "lift" : "card";
        if (!actions.startCardDrag(target.cardId, mode, { x: event.x, y: event.y })) return;
        begin(event, mode, true);
        actions.changed();
        return;
      }

      const mode: DragMode =
        event.button === 2 || event.button === 1 || event.shiftKey || event.altKey
          ? "orbit"
          : event.ctrlKey || event.metaKey
            ? "move"
            : "pan";

      // A left press on a card's open area waits: it is a click unless it moves.
      const deferCapture = target.kind === "cardOpen" && mode === "pan" && event.button === 0;
      begin(event, mode, !deferCapture, target.kind === "cardOpen" && deferCapture ? target.cardId : undefined);
      if (mode === "orbit") {
        actions.showPivot(true);
        actions.changed();
      }
    },

    move(event) {
      const at = { x: event.x, y: event.y };
      if (pointers.has(event.id)) pointers.set(event.id, at);

      if (pinch && pointers.size >= 2) {
        const next = measurePinch();
        actions.pinch(pinch, next);
        pinch = next;
        actions.changed();
        return;
      }

      if (!drag || drag.id !== event.id) return;
      const current = drag;

      if (!current.moved) {
        if (Math.hypot(at.x - current.start.x, at.y - current.start.y) < DRAG_THRESHOLD_PX) return;
        current.moved = true;
        if (!current.captured) {
          current.captured = true;
          actions.capture(event.id);
          actions.setNavigating(true);
        }
      }

      const prev = current.last;
      const dx = at.x - prev.x;
      const dy = at.y - prev.y;
      const dt = Math.max(0.008, (event.time - current.lastMoveTime) / 1000);
      current.last = at;
      current.lastMoveTime = event.time;

      if (current.mode === "orbit") {
        actions.orbit(dx, dy, at);
      } else if (current.mode === "pan") {
        const moved = actions.pan(prev, at);
        current.velX = current.velX * 0.55 + (moved.dx / dt) * 0.45;
        current.velZ = current.velZ * 0.55 + (moved.dz / dt) * 0.45;
      } else if (current.mode === "move") {
        actions.moveAlong(current.start, -dy * MOVE_NOTCHES_PER_PX, at);
      } else {
        actions.dragCard(at, current.start, current.mode === "card" && (event.ctrlKey || event.metaKey));
      }
      actions.changed();
    },

    up(event) {
      pointers.delete(event.id);
      if (pointers.size < 2) pinch = null;

      const current = drag;
      if (current && current.id === event.id) {
        if (current.mode === "orbit") actions.showPivot(false);
        if (current.mode === "lift" || current.mode === "card") actions.endCardDrag();

        if (current.moved && current.mode === "pan") {
          const recent = event.time - current.lastMoveTime < INERTIA_MAX_IDLE_MS;
          if (recent && Math.hypot(current.velX, current.velZ) > INERTIA_MIN_SPEED) {
            actions.inertia(current.velX * INERTIA_FACTOR, current.velZ * INERTIA_FACTOR);
          }
          if (current.cardOpenId) actions.suppressClicks(SUPPRESS_CLICK_MS);
        } else if (!event.cancelled && !current.moved) {
          if (current.cardOpenId) actions.clickCard(current.cardOpenId);
          else if (current.mode === "pan") actions.tap({ x: event.x, y: event.y });
        }
        drag = null;
      }
      actions.setNavigating(false);
      actions.ended();
    },

    reset() {
      drag = null;
      pinch = null;
      pointers.clear();
      actions.showPivot(false);
      actions.setNavigating(false);
    },

    state() {
      if (pinch && pointers.size >= 2) return "pinch";
      if (!drag) return "idle";
      if (!drag.moved) return "pending";
      if (drag.mode === "card") return "cardDrag";
      return drag.mode;
    },
  };
}
