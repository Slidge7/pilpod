import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import "./SpaceGestureWidget.css";
import { IconStayOnTop } from "../../../../../shared/ui/icons";

export type GestureKind = "pan" | "move-in" | "move-out" | "rotate" | "tilt" | "orbit";

export type SpaceGestureHandle = {
  show: (kind: Exclude<GestureKind, "orbit">, x: number, y: number, opts?: { angle?: number; dir?: number }) => void;
  hide: () => void;
};

type Props = {
  onOrbit: (dx: number, dy: number) => void;
  onOrbitStart?: () => void;
  onOrbitEnd?: () => void;
  onStepMove: (notches: number) => void;
  onWheel: (event: WheelEvent) => void;
};

const LINGER_MS = 2600;
const ACTIVE_MS = 560;

const LABELS: Record<GestureKind, string> = {
  pan: "Pan",
  "move-in": "Move in",
  "move-out": "Move out",
  rotate: "Rotate",
  tilt: "Tilt",
  orbit: "Drag ↔ Rotate · ↕ Tilt",
};

function GestureGlyph({ kind, angle, dir }: { kind: GestureKind; angle: number; dir: number }) {
  switch (kind) {
    case "pan":
      return (
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <g style={{ transform: `rotate(${angle}rad)`, transformOrigin: "24px 24px" }}>
            <path d="M24 10v28M24 10l-7 8M24 10l7 8" />
          </g>
        </svg>
      );
    case "move-in":
      return (
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <path d="M8 40 19 27M40 40 29 27M8 8l11 13M40 8 29 21" />
          <rect x="18.5" y="18" width="11" height="12" rx="2.5" />
        </svg>
      );
    case "move-out":
      return (
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <path d="M19 27 9 37M29 27l10 10M19 21 9 11M29 21l10-10" />
          <path d="M9 37v-6M9 37h6M39 37v-6M39 37h-6M9 11v6M9 11h6M39 11v6M39 11h-6" />
        </svg>
      );
    case "rotate":
      return (
        <svg viewBox="0 0 48 48" style={{ transform: `scaleX(${dir || 1})` }} aria-hidden="true">
          <path d="M38 24a14 14 0 1 1-4.2-10M38 9v8h-8" />
        </svg>
      );
    case "tilt":
      return (
        <svg viewBox="0 0 48 48" style={{ transform: `scaleY(${dir || 1})` }} aria-hidden="true">
          <path d="M10 31c8-10 20-10 28 0" />
          <path d="M24 9v15M24 9l-5 6M24 9l5 6" />
        </svg>
      );
    case "orbit":
      return (
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <ellipse cx="24" cy="24" rx="15" ry="6.2" />
          <path d="M24 8v32M24 8l-4 4.5M24 8l4 4.5M24 40l-4-4.5M24 40l4-4.5" />
          <path d="M8 24l4.5-3.2M8 24l4.5 3.2M40 24l-4.5-3.2M40 24l-4.5 3.2" />
        </svg>
      );
  }
}

/**
 * Floating 3D cursor gesture & hover-to-orbit/tilt widget inspired by Danva's `#gfx`,
 * enhanced with glassmorphic styling, smooth pinning, and built-in Move In / Move Out controls.
 */
export const SpaceGestureWidget = forwardRef<SpaceGestureHandle, Props>(function SpaceGestureWidget(
  { onOrbit, onOrbitStart, onOrbitEnd, onStepMove, onWheel },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [linger, setLinger] = useState(false);
  const [grabbable, setGrabbable] = useState(false);
  const [hot, setHot] = useState(false);
  const [grabbing, setGrabbing] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [kind, setKind] = useState<GestureKind>("orbit");
  const [angle, setAngle] = useState(0);
  const [dir, setDir] = useState(1);
  const [pos, setPos] = useState({ x: 140, y: 140 });

  const stateRef = useRef({ hot: false, grabbing: false, pinned: false, grabbable: false });
  stateRef.current = { hot, grabbing, pinned, grabbable };

  const hideTimer = useRef<number>(0);
  const lingerTimer = useRef<number>(0);
  const grabRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const wheelCb = useRef(onWheel);
  wheelCb.current = onWheel;

  // Both only touch refs and state setters, so they stay stable for the imperative handle.
  const clearTimers = useCallback(() => {
    window.clearTimeout(hideTimer.current);
    window.clearTimeout(lingerTimer.current);
  }, []);

  const scheduleLinger = useCallback(() => {
    clearTimers();
    if (stateRef.current.pinned || stateRef.current.hot || stateRef.current.grabbing) return;
    if (!stateRef.current.grabbable) {
      setVisible(false);
      setLinger(false);
      return;
    }
    setLinger(true);
    lingerTimer.current = window.setTimeout(() => {
      if (stateRef.current.pinned || stateRef.current.hot || stateRef.current.grabbing) return;
      setVisible(false);
      setLinger(false);
      setGrabbable(false);
    }, LINGER_MS);
  }, [clearTimers]);

  useImperativeHandle(
    ref,
    () => ({
      show(nextKind, x, y, opts) {
        if (stateRef.current.hot || stateRef.current.grabbing) return;
        const canGrab = nextKind === "move-in" || nextKind === "move-out" || nextKind === "pan";
        clearTimers();
        setKind(nextKind);
        if (opts?.angle !== undefined) setAngle(opts.angle);
        if (opts?.dir !== undefined) setDir(opts.dir);

        if (!stateRef.current.pinned) {
          const parent = rootRef.current?.parentElement;
          const pw = parent?.clientWidth || window.innerWidth;
          const ph = parent?.clientHeight || window.innerHeight;
          const clampedX = Math.max(46, Math.min(pw - 110, Math.round(x + 24)));
          const clampedY = Math.max(76, Math.min(ph - 120, Math.round(y + 20)));
          setPos({ x: clampedX, y: clampedY });
        }

        setGrabbable(canGrab || stateRef.current.pinned);
        stateRef.current.grabbable = canGrab || stateRef.current.pinned;
        setLinger(false);
        setVisible(true);

        if (!stateRef.current.pinned) {
          hideTimer.current = window.setTimeout(() => {
            if (canGrab) scheduleLinger();
            else {
              setVisible(false);
              setLinger(false);
            }
          }, ACTIVE_MS);
        } else {
          hideTimer.current = window.setTimeout(() => {
            if (stateRef.current.pinned && !stateRef.current.grabbing) {
              setKind("orbit");
            }
          }, 700);
        }
      },
      hide() {
        if (stateRef.current.pinned || stateRef.current.hot || stateRef.current.grabbing) return;
        clearTimers();
        setVisible(false);
        setLinger(false);
        setGrabbable(false);
      },
    }),
    [clearTimers, scheduleLinger],
  );

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      wheelCb.current(e);
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, []);

  const isInteractive = visible && (grabbable || pinned || hot);

  const handleEnter = () => {
    if (!isInteractive) return;
    clearTimers();
    setHot(true);
    setLinger(false);
    setKind("orbit");
  };

  const handleLeave = () => {
    if (grabRef.current) return;
    setHot(false);
    if (!pinned) {
      scheduleLinger();
    }
  };

  const handleOrbDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isInteractive) return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    grabRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    setGrabbing(true);
    setHot(true);
    setKind("orbit");
    onOrbitStart?.();
  };

  const handleOrbMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grabRef.current;
    if (!g || g.id !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    g.x = e.clientX;
    g.y = e.clientY;
    onOrbit(dx, dy);
  };

  const handleOrbEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grabRef.current;
    if (!g || g.id !== e.pointerId) return;
    grabRef.current = null;
    setGrabbing(false);
    onOrbitEnd?.();
    const rect = rootRef.current?.getBoundingClientRect();
    const inside =
      rect && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    if (!inside) {
      setHot(false);
      if (!pinned) scheduleLinger();
    }
  };

  const togglePin = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !pinned;
    setPinned(next);
    stateRef.current.pinned = next;
    clearTimers();
    if (next) {
      setVisible(true);
      setLinger(false);
      setGrabbable(true);
      setKind("orbit");
    } else if (!hot) {
      scheduleLinger();
    }
  };

  const classes = [
    "sky-space-gfx",
    visible || pinned ? "is-on" : "",
    isInteractive ? "is-grabbable" : "",
    linger && !pinned && !hot ? "is-linger" : "",
    hot ? "is-hot" : "",
    grabbing ? "is-grabbing" : "",
    pinned ? "is-pinned" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={rootRef}
      className={classes}
      data-kind={kind}
      data-space-ui
      style={{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)` }}
      onPointerEnter={handleEnter}
      onPointerLeave={handleLeave}
    >
      {/* Interactive Orbital Gimbal Core */}
      <div
        className="sky-space-gfx__orb"
        onPointerDown={handleOrbDown}
        onPointerMove={handleOrbMove}
        onPointerUp={handleOrbEnd}
        onPointerCancel={handleOrbEnd}
        title={isInteractive ? "Drag to rotate (↔) & tilt (↕) · Scroll to move in/out" : undefined}
      >
        <GestureGlyph kind={kind} angle={angle} dir={dir} />
      </div>

      {/* Micro Action Collar (appears on hover or while pinned: Move in, Move out, Pin) */}
      <div className="sky-space-gfx__collar" aria-label="Space camera orb controls">
        <button
          type="button"
          className="sky-space-gfx__mini"
          onClick={(e) => {
            e.stopPropagation();
            onStepMove(1.25);
          }}
          title="Move in"
          aria-label="Move in"
        >
          +
        </button>
        <button
          type="button"
          className="sky-space-gfx__mini"
          onClick={(e) => {
            e.stopPropagation();
            onStepMove(-1.25);
          }}
          title="Move out"
          aria-label="Move out"
        >
          −
        </button>
        <button
          type="button"
          className={`sky-space-gfx__mini sky-space-gfx__pin${pinned ? " is-active" : ""}`}
          onClick={togglePin}
          title={pinned ? "Unpin orb widget" : "Pin orb widget here"}
          aria-label={pinned ? "Unpin orb widget" : "Pin orb widget"}
          aria-pressed={pinned}
        >
          <IconStayOnTop />
        </button>
      </div>

      <span className="sky-space-gfx__label">{grabbing ? "Orbiting ↔ · Tilting ↕" : LABELS[kind]}</span>
    </div>
  );
});
