import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { IconFolderOpen, IconGrip, IconImage, IconSkipBack, IconSkipForward } from "../../../../../shared/ui/icons";
import { prettyWallpaperName } from "../../../../media-dashboard";
import { useSectionActive } from "../../../navigation/SidebarSlot";
import {
  DEFAULT_AERIAL_PITCH,
  DEFAULT_TARGET_Y,
  MAX_DISTANCE,
  MAX_PITCH,
  MIN_DISTANCE,
  MIN_PITCH,
  SpaceCamera,
  clamp,
  type AerialViewOptions,
  type CameraState,
} from "../lib/camera";
import { navigateWheel } from "../lib/navigation";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  CARD_Y,
  MAX_CARD_Y,
  MIN_CARD_Y,
  rectBounds,
  type Bounds,
  type SpaceArea,
  type SpaceCard,
  type SpaceTown,
  type SpaceWorld,
} from "../lib/layout";
import { renderSpaceScene, type SpaceThemeColors } from "../lib/renderer";
import { SpaceWallSkybox } from "../lib/wallSkybox";
import {
  SPACE_WALL_FIT_OPTIONS,
  SPACE_WALL_SHAPE_OPTIONS,
  type SpaceWallState,
} from "../hooks/useSpaceWallpapers";
import { SpaceGestureWidget, type SpaceGestureHandle } from "./SpaceGestureWidget";

export type SpaceHandle = {
  frame: (bounds?: Bounds) => void;
  aerialOrbit: (bounds: Bounds, options?: AerialViewOptions) => void;
  applyAerialView: (bounds: Bounds, options?: AerialViewOptions) => void;
  toggleOrbit: (fallbackBounds?: Bounds, options?: AerialViewOptions) => void;
  stopOrbit: () => void;
  focusCard: (card: SpaceCard) => void;
};

type Props = {
  world: SpaceWorld;
  selectedTownId: string | null;
  focusedCardId: string | null;
  matching: ReadonlySet<string> | null;
  playingTrackKey: string | null;
  wallState?: SpaceWallState;
  onOpenWallpaperSettings?: () => void;
  onOrbitChange?: (active: boolean) => void;
  onSelectTownFromMap?: (town: SpaceTown) => void;
  onClearSelection?: () => void;
  onFocusCard?: (cardId: string | null) => void;
  onStepCard?: (dir: 1 | -1) => void;
  onSelectHotkey?: (index: number) => void;
  onResetAll?: () => void;
  renderCard: (card: SpaceCard) => ReactNode;
  renderTown: (town: SpaceTown) => ReactNode;
  renderArea: (area: SpaceArea) => ReactNode;
  onMoveCard: (card: SpaceCard, x: number, z: number, y?: number) => void;
};

const CAMERA_KEY = "pilpod-space-camera:v2";
const arrowAngle = (vx: number, vy: number) => Math.atan2(vx, -vy);

export const SpaceCanvas = forwardRef<SpaceHandle, Props>(function SpaceCanvas(props, ref) {
  const root = useRef<HTMLDivElement>(null);
  const skyboxCanvas = useRef<HTMLCanvasElement>(null);
  const skyboxRef = useRef<SpaceWallSkybox | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const gestureWidget = useRef<SpaceGestureHandle>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const signs = useRef(new Map<string, HTMLDivElement>());
  const cardScales = useRef(new Map<string, number>());
  const marker = useRef<SVGCircleElement>(null);
  const fovCone = useRef<SVGPathElement>(null);
  const zoomLabel = useRef<HTMLOutputElement>(null);
  const camera = useRef(new SpaceCamera());
  const latest = useRef(props);
  const wake = useRef<() => void>(() => {});
  const syncOrbitRef = useRef<() => void>(() => {});
  const showPivotRef = useRef(false);
  const pivotTimerRef = useRef<number>(0);
  const liftingCardRef = useRef<string | null>(null);
  const active = useSectionActive();
  const [help, setHelp] = useState(false);
  const [wallsMenu, setWallsMenu] = useState(false);

  latest.current = props;

  const flashPivot = () => {
    showPivotRef.current = true;
    window.clearTimeout(pivotTimerRef.current);
    pivotTimerRef.current = window.setTimeout(() => {
      showPivotRef.current = false;
      wake.current();
    }, 520);
  };

  useImperativeHandle(
    ref,
    () => ({
      frame: (bounds) => {
        camera.current.frame(bounds ?? latest.current.world.bounds);
        syncOrbitRef.current();
        wake.current();
      },
      aerialOrbit: (bounds, options) => {
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        if (reduced) {
          camera.current.startAerialOrbit(bounds, { ...options, circling: false });
        } else {
          camera.current.startAerialOrbit(bounds, options);
        }
        syncOrbitRef.current();
        wake.current();
      },
      applyAerialView: (bounds, options) => {
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        camera.current.applyAerialView(
          bounds,
          reduced ? { ...options, circling: false } : options,
        );
        syncOrbitRef.current();
        wake.current();
      },
      toggleOrbit: (fallbackBounds, options) => {
        if (camera.current.orbitActive) {
          camera.current.stopOrbit();
        } else {
          camera.current.resumeOrbit(fallbackBounds, options);
        }
        syncOrbitRef.current();
        wake.current();
      },
      stopOrbit: () => {
        camera.current.stopOrbit();
        syncOrbitRef.current();
        wake.current();
      },
      focusCard: (card) => {
        camera.current.focusPoint({ x: card.x, y: card.y, z: card.z });
        syncOrbitRef.current();
        wake.current();
      },
    }),
    [],
  );

  useEffect(() => {
    wake.current();
  }, [props.world, props.matching, props.selectedTownId, props.focusedCardId, props.playingTrackKey]);

  useEffect(() => {
    const skybox = skyboxRef.current;
    if (!skybox) return;
    const ws = props.wallState;
    skybox.setConfig({
      enabled: Boolean(ws?.enabled),
      shape: ws?.shape ?? "dome",
      fit: ws?.fit ?? "center",
      walls: ws?.walls ?? null,
      dome: ws?.dome ?? null,
      domeYawDeg: ws?.domeYawDeg ?? 0,
      domeHorizonDeg: ws?.domeHorizonDeg ?? 0,
    });
    wake.current();
  }, [
    props.wallState?.enabled,
    props.wallState?.shape,
    props.wallState?.fit,
    props.wallState?.walls,
    props.wallState?.dome,
    props.wallState?.domeYawDeg,
    props.wallState?.domeHorizonDeg,
  ]);

  useEffect(() => {
    if (!active || !root.current || !canvas.current) return;
    const el = root.current;
    const surface = canvas.current;
    const skyboxSurface = skyboxCanvas.current;
    const ctx = surface.getContext("2d");
    if (!ctx) return;

    const skybox = skyboxSurface ? new SpaceWallSkybox(skyboxSurface) : null;
    skyboxRef.current = skybox;
    if (skybox && latest.current.wallState) {
      const ws = latest.current.wallState;
      skybox.setConfig({
        enabled: ws.enabled,
        shape: ws.shape,
        fit: ws.fit,
        walls: ws.walls,
        dome: ws.dome,
        domeYawDeg: ws.domeYawDeg,
        domeHorizonDeg: ws.domeHorizonDeg,
      });
    }

    const cam = camera.current;
    let frameId = 0;
    let lastTime = 0;
    let initialized = false;
    let disposed = false;
    let lastHadCards = false;
    let lastReportedOrbit = cam.orbitActive;
    let suppressClickUntil = 0;

    const pointers = new Map<number, { x: number; y: number }>();
    let gesture: { x: number; y: number; distance: number } | null = null;
    let drag: {
      id: number;
      mode: "pan" | "orbit" | "move" | "card" | "lift";
      x: number;
      y: number;
      sx: number;
      sy: number;
      moved: boolean;
      captured: boolean;
      cardOpenId?: string;
      card?: SpaceCard;
      offsetX?: number;
      offsetY?: number;
      offsetZ?: number;
      depth?: number;
      startCardY?: number;
      lastMoveTime: number;
      velX: number;
      velZ: number;
    } | null = null;
    const keys = new Set<string>();

    let colors: SpaceThemeColors = {
      dark: document.documentElement.classList.contains("dark"),
      grid: "#64748b",
      text: "#64748b",
      accent: "#8b5cf6",
      playing: "#ef4444",
      cardBg: "#1e293b",
    };

    const readColors = () => {
      const style = getComputedStyle(el);
      colors = {
        dark: document.documentElement.classList.contains("dark"),
        grid: style.getPropertyValue("--pilpod-text-muted").trim() || "#64748b",
        text: style.color,
        accent: style.getPropertyValue("--sky-accent").trim() || "#8b5cf6",
        playing: style.getPropertyValue("--pilpod-playback-red").trim() || "#ef4444",
        cardBg: style.getPropertyValue("--pilpod-bg-card").trim() || "#1e293b",
      };
    };

    const reportOrbit = () => {
      if (cam.orbitActive !== lastReportedOrbit) {
        lastReportedOrbit = cam.orbitActive;
        latest.current.onOrbitChange?.(cam.orbitActive);
      }
    };
    syncOrbitRef.current = reportOrbit;

    const save = () => {
      if (!initialized) return;
      try {
        localStorage.setItem(CAMERA_KEY, JSON.stringify(cam.goal));
      } catch {
        /* camera persistence is optional */
      }
    };

    const request = () => {
      if (!disposed && !frameId) frameId = requestAnimationFrame(render);
    };
    wake.current = request;

    const placeSign = (
      id: string,
      point: { x: number; y: number; z: number },
      width: number,
      opacity = 1,
      dimmed = false,
      selected = false,
    ) => {
      const node = signs.current.get(id);
      if (!node) return;
      const p = cam.project(point);
      const overview = p.scale < 0.17;
      node.classList.toggle("is-overview", overview);
      node.classList.toggle("is-selected", selected);
      if (id.startsWith("area:") && overview) {
        node.hidden = true;
        return;
      }
      if (id.startsWith("town:") && overview) width = 176;
      node.hidden = !p.visible || p.x < -width || p.x > cam.width + width || p.y < -100 || p.y > cam.height + 100;
      if (node.hidden) return;
      node.style.transform = `translate3d(${p.x - width / 2}px, ${p.y - 28}px, 0)`;
      node.style.width = `${width}px`;
      node.style.opacity = String(dimmed ? opacity * 0.62 : opacity);
      node.style.zIndex = String(Math.max(1, (selected ? 11500 : 10000) - Math.round(p.depth)));
    };

    function render(time: number) {
      frameId = 0;
      if (disposed) return;
      const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 1 / 60;
      lastTime = time;
      const timeSec = time / 1000;
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      const { world, matching, selectedTownId, focusedCardId, playingTrackKey } = latest.current;

      if (!initialized || (!lastHadCards && world.cards.length > 0)) {
        if (!initialized) {
          let restored = false;
          try {
            const state: Partial<CameraState> = JSON.parse(localStorage.getItem(CAMERA_KEY) ?? "null");
            if (state && Object.keys(cam.current).every((key) => Number.isFinite(state[key as keyof CameraState]))) {
              cam.goal = { ...cam.goal, ...state };
              cam.goal.pitch = clamp(cam.goal.pitch, MIN_PITCH, MAX_PITCH);
              cam.goal.distance = clamp(cam.goal.distance, MIN_DISTANCE, MAX_DISTANCE);
              cam.current = { ...cam.goal };
              restored = true;
            }
          } catch {
            /* invalid saved camera gets a fresh fit */
          }
          if (!restored) cam.frame(world.bounds, true);
        } else {
          cam.frame(world.bounds);
        }
        initialized = true;
      }
      lastHadCards = world.cards.length > 0;

      // Smooth keyboard game flight (WASD / Arrows move, Q/E rotate, R/F tilt, Shift boosts).
      if (keys.size) {
        const boost = keys.has("shift") ? 2.1 : 1;
        const step = Math.max(420, cam.goal.distance * 0.62) * dt * boost;
        const forward = (keys.has("w") || keys.has("arrowup") ? 1 : 0) - (keys.has("s") || keys.has("arrowdown") ? 1 : 0);
        const right = (keys.has("d") || keys.has("arrowright") ? 1 : 0) - (keys.has("a") || keys.has("arrowleft") ? 1 : 0);
        const rot = (keys.has("e") ? 1 : 0) - (keys.has("q") ? 1 : 0);
        const tilt = (keys.has("r") ? 1 : 0) - (keys.has("f") ? 1 : 0);
        if (forward || right) {
          cam.stopOrbit();
          cam.vx = 0;
          cam.vz = 0;
          cam.goal.x += (-Math.sin(cam.goal.yaw) * forward + Math.cos(cam.goal.yaw) * right) * step;
          cam.goal.z += (-Math.cos(cam.goal.yaw) * forward - Math.sin(cam.goal.yaw) * right) * step;
          cam.goal.y = DEFAULT_TARGET_Y;
        }
        if (rot) {
          cam.stopOrbit();
          cam.goal.yaw += rot * 1.45 * dt;
        }
        if (tilt) {
          cam.setPitch(cam.goal.pitch + tilt * 1.05 * dt);
        }
      }

      const moving = cam.step(dt);
      reportOrbit();

      // If the user has freely panned/flown far outside the selected browser's island,
      // automatically unselect that browser so cards in the new browser stay at 100% crisp opacity!
      if (selectedTownId && !cam.orbitActive && !drag?.card && !focusedCardId) {
        const sel = world.towns.find((t) => t.id === selectedTownId);
        if (sel) {
          const pad = 520;
          const out =
            cam.current.x < sel.x - pad ||
            cam.current.x > sel.x + sel.w + pad ||
            cam.current.z < sel.z - pad ||
            cam.current.z > sel.z + sel.d + pad;
          if (out) {
            latest.current.onClearSelection?.();
          }
        }
      }

      const dpr = Math.min(devicePixelRatio || 1, 2);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

      const roomBounds = skybox?.hasWalls
        ? skybox.render(cam, world.bounds, colors.dark, colors.accent)
        : (skybox?.clear(), null);

      const projectedCards = renderSpaceScene({
        ctx: ctx!,
        cam,
        world,
        colors,
        timeSec,
        selectedTownId,
        focusedCardId,
        liftingCardId: liftingCardRef.current,
        showPivot: showPivotRef.current,
        roomBounds,
        matching,
        playingTrackKey,
        reducedMotion,
      });

      let hasAnimatedAudio = false;
      for (const item of projectedCards) {
        const { card, p, scale, full, far, matched, dimmed, playing } = item;
        if (playing && !dimmed) hasAnimatedAudio = true;
        cardScales.current.set(card.id, scale);
        const node = nodes.current.get(card.id);
        if (!node) continue;

        // Always reset opacity deterministically so cards can NEVER get stuck dimmed!
        const targetOpacity = !matched ? "0.28" : dimmed ? "0.62" : "1";
        node.style.opacity = targetOpacity;
        node.classList.toggle("is-dimmed", dimmed || !matched);
        node.classList.toggle("is-lifting", liftingCardRef.current === card.id);

        node.hidden = !full;
        if (!full) continue;

        node.classList.toggle("is-far", far);
        node.classList.toggle("is-focused", card.id === focusedCardId);
        node.style.transform = `translate3d(${p.x - (CARD_WIDTH * scale) / 2}px, ${p.y - (CARD_HEIGHT * scale) / 2}px, 0) scale(${scale})`;
        const depthZ = 20000 - Math.min(19000, Math.round(p.depth));
        const zOrder =
          liftingCardRef.current === card.id
            ? 20800
            : card.id === focusedCardId
              ? 20500
              : dimmed
                ? Math.max(1, depthZ - 3000)
                : depthZ;
        node.style.zIndex = String(zOrder);
      }

      world.towns.forEach((town) => {
        const isSelected = selectedTownId === town.id;
        const isDimmed = Boolean(selectedTownId) && !isSelected;
        placeSign(`town:${town.id}`, { x: town.x + town.w / 2, y: 74, z: town.z + 60 }, 246, 1, isDimmed, isSelected);
      });
      world.areas.forEach((area) => {
        const isDimmed = Boolean(selectedTownId) && area.townId !== selectedTownId;
        placeSign(
          `area:${area.id}`,
          { x: area.x + area.w / 2, y: 20, z: area.z + 74 },
          216,
          cam.goal.distance > 14000 ? 0.65 : 1,
          isDimmed,
          false,
        );
      });

      // Update tactical minimap camera dot + live rotating FOV radar cone.
      const pos = cam.position;
      if (marker.current) {
        marker.current.setAttribute("cx", String(cam.current.x));
        marker.current.setAttribute("cy", String(cam.current.z));
      }
      if (fovCone.current) {
        const dirX = cam.current.x - pos.x;
        const dirZ = cam.current.z - pos.z;
        const len = Math.max(1, Math.hypot(dirX, dirZ));
        const ux = dirX / len;
        const uz = dirZ / len;
        const coneLen = clamp(cam.current.distance * 0.72, 420, 3200);
        const spread = 0.44;
        const cosS = Math.cos(spread);
        const sinS = Math.sin(spread);
        const lx = pos.x + (ux * cosS - uz * sinS) * coneLen;
        const lz = pos.z + (ux * sinS + uz * cosS) * coneLen;
        const rx = pos.x + (ux * cosS + uz * sinS) * coneLen;
        const rz = pos.z + (-ux * sinS + uz * cosS) * coneLen;
        fovCone.current.setAttribute("d", `M ${pos.x} ${pos.z} L ${lx} ${lz} L ${rx} ${rz} Z`);
      }

      if (zoomLabel.current) {
        zoomLabel.current.textContent = `${Math.round((cam.focal / cam.current.distance) * 100)}%`;
      }

      const keepAnimating =
        moving ||
        keys.size > 0 ||
        (!reducedMotion && (hasAnimatedAudio || Boolean(selectedTownId)));
      if (keepAnimating) {
        request();
      } else {
        lastTime = 0;
        save();
      }
    }

    const resize = () => {
      const rect = el.getBoundingClientRect();
      const dpr = Math.min(devicePixelRatio || 1, 2);
      if (!rect.width || !rect.height) return;
      cam.resize(rect.width, rect.height);
      const pxW = Math.round(rect.width * dpr);
      const pxH = Math.round(rect.height * dpr);
      surface.width = pxW;
      surface.height = pxH;
      if (skyboxSurface) {
        skyboxSurface.width = pxW;
        skyboxSurface.height = pxH;
      }
      request();
    };

    const local = (event: PointerEvent | WheelEvent) => {
      const rect = el.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };

    const measureGesture = () => {
      const [a, b] = [...pointers.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
    };

    const captureClick = (event: MouseEvent) => {
      if (performance.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickUntil = 0;
      }
    };

    const down = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      const liftHandle = target.closest<HTMLElement>("[data-space-lift]");
      const moveHandle = target.closest<HTMLElement>("[data-space-drag]");
      const cardOpen = target.closest<HTMLElement>(".sky-card__open");
      const cardWrapper = target.closest<HTMLElement>("[data-space-card]");

      if (
        !liftHandle &&
        !moveHandle &&
        !cardOpen &&
        target.closest("button,input,select,a,[role=button],[role=dialog],[data-space-ui]")
      ) {
        return;
      }

      el.focus({ preventScroll: true });
      const p = local(event);
      pointers.set(event.pointerId, p);

      if (pointers.size === 2) {
        gesture = measureGesture();
        drag = null;
        el.setPointerCapture(event.pointerId);
        return;
      }

      // Dedicated vertical Height (altitude) adjuster handle on card!
      if (liftHandle) {
        const card = latest.current.world.cards.find((c) => c.id === liftHandle.dataset.spaceLift);
        if (!card) return;
        const proj = cam.project(card);
        liftingCardRef.current = card.id;
        drag = {
          id: event.pointerId,
          mode: "lift",
          card,
          ...p,
          sx: p.x,
          sy: p.y,
          moved: true,
          captured: true,
          depth: Math.max(200, proj.depth),
          startCardY: card.y,
          lastMoveTime: performance.now(),
          velX: 0,
          velZ: 0,
        };
        event.preventDefault();
        el.setPointerCapture(event.pointerId);
        el.classList.add("is-navigating");
        request();
        return;
      }

      // 3D Move grip handle (Danva-style: drags freely in 3D including height Y; Ctrl keeps height flat!).
      if (moveHandle) {
        const card = latest.current.world.cards.find((c) => c.id === moveHandle.dataset.spaceDrag);
        if (!card) return;
        const proj = cam.project(card);
        const groundPt = cam.ground(p.x, p.y, card.y);
        const unprojPt = cam.unproject(p.x, p.y, proj.depth);
        liftingCardRef.current = card.id;
        drag = {
          id: event.pointerId,
          mode: "card",
          card,
          ...p,
          sx: p.x,
          sy: p.y,
          moved: true,
          captured: true,
          depth: Math.max(120, proj.depth),
          offsetX: (groundPt ? groundPt.x : unprojPt.x) - card.x,
          offsetY: unprojPt.y - card.y,
          offsetZ: (groundPt ? groundPt.z : unprojPt.z) - card.z,
          lastMoveTime: performance.now(),
          velX: 0,
          velZ: 0,
        };
        event.preventDefault();
        el.setPointerCapture(event.pointerId);
        el.classList.add("is-navigating");
        request();
        return;
      }

      const mode: "pan" | "orbit" | "move" =
        event.button === 2 || event.button === 1 || event.shiftKey || event.altKey
          ? "orbit"
          : event.ctrlKey || event.metaKey
            ? "move"
            : "pan";

      const deferCapture = Boolean(cardOpen) && mode === "pan" && event.button === 0;

      drag = {
        id: event.pointerId,
        mode,
        ...p,
        sx: p.x,
        sy: p.y,
        moved: false,
        captured: !deferCapture,
        cardOpenId: deferCapture ? cardWrapper?.dataset.spaceCard : undefined,
        lastMoveTime: performance.now(),
        velX: 0,
        velZ: 0,
      };

      if (!deferCapture) {
        event.preventDefault();
        el.setPointerCapture(event.pointerId);
        el.classList.add("is-navigating");
        if (mode === "orbit") {
          showPivotRef.current = true;
          request();
        }
      }
    };

    const move = (event: PointerEvent) => {
      const p = local(event);
      if (pointers.has(event.pointerId)) pointers.set(event.pointerId, p);

      if (gesture && pointers.size >= 2) {
        const next = measureGesture();
        cam.panGround(gesture.x, gesture.y, next.x, next.y);
        if (gesture.distance > 8) {
          cam.moveAt(next.x, next.y, Math.log(next.distance / gesture.distance) * 5);
        }
        gesture = next;
        reportOrbit();
        request();
        return;
      }

      if (!drag || drag.id !== event.pointerId) return;
      const distFromStart = Math.hypot(p.x - drag.sx, p.y - drag.sy);

      if (!drag.moved) {
        if (distFromStart < 5) return;
        drag.moved = true;
        if (!drag.captured) {
          drag.captured = true;
          try {
            el.setPointerCapture(event.pointerId);
          } catch {
            /* ignore capture errors on synthetic events */
          }
          el.classList.add("is-navigating");
        }
      }

      const prevX = drag.x;
      const prevY = drag.y;
      const dx = p.x - prevX;
      const dy = p.y - prevY;
      const now = performance.now();
      const moveDt = Math.max(0.008, (now - drag.lastMoveTime) / 1000);
      drag.x = p.x;
      drag.y = p.y;
      drag.lastMoveTime = now;

      if (drag.mode === "orbit") {
        cam.orbit(dx, dy, false);
        showPivotRef.current = true;
        if (Math.abs(dy) > Math.abs(dx)) {
          gestureWidget.current?.show("tilt", p.x, p.y, { dir: Math.sign(-dy) || 1 });
        } else if (dx !== 0) {
          gestureWidget.current?.show("rotate", p.x, p.y, { dir: Math.sign(dx) || 1 });
        }
      } else if (drag.mode === "pan") {
        const beforeX = cam.goal.x;
        const beforeZ = cam.goal.z;
        cam.panGround(prevX, prevY, p.x, p.y);
        const instVx = (cam.goal.x - beforeX) / moveDt;
        const instVz = (cam.goal.z - beforeZ) / moveDt;
        drag.velX = drag.velX * 0.55 + instVx * 0.45;
        drag.velZ = drag.velZ * 0.55 + instVz * 0.45;
        if (dx || dy) {
          gestureWidget.current?.show("pan", p.x, p.y, { angle: arrowAngle(dx, dy) });
        }
      } else if (drag.mode === "move") {
        const notches = -dy * 0.025;
        if (cam.moveAt(drag.sx, drag.sy, notches) && dy !== 0) {
          gestureWidget.current?.show(notches > 0 ? "move-in" : "move-out", p.x, p.y);
        }
      } else if (drag.mode === "lift" && drag.card) {
        const area = latest.current.world.areas.find((a) => a.id === drag!.card!.areaId);
        if (area) {
          const depth = drag.depth ?? cam.current.distance;
          const worldPerPx = depth / Math.max(200, cam.focal);
          const nextY = clamp(
            Math.round(((drag.startCardY ?? CARD_Y) - (p.y - drag.sy) * worldPerPx * 1.15) / 10) * 10,
            MIN_CARD_Y,
            MAX_CARD_Y,
          );
          latest.current.onMoveCard(drag.card, drag.card.x - area.x, drag.card.z - area.z, nextY);
        }
      } else if (drag.mode === "card" && drag.card) {
        const area = latest.current.world.areas.find((a) => a.id === drag!.card!.areaId);
        if (area) {
          if (event.ctrlKey || event.metaKey) {
            // Ctrl+drag slides flat over the platform at the card's current height.
            const point = cam.ground(p.x, p.y, drag.card.y);
            if (point) {
              latest.current.onMoveCard(
                drag.card,
                Math.round((point.x - (drag.offsetX ?? 0) - area.x) / 20) * 20,
                Math.round((point.z - (drag.offsetZ ?? 0) - area.z) / 20) * 20,
                drag.card.y,
              );
            }
          } else {
            // Danva-style 3D drag: moves smoothly across X, Z AND height Y!
            const pt = cam.unproject(p.x, p.y, drag.depth ?? cam.current.distance);
            const nextX = Math.round((pt.x - area.x) / 20) * 20;
            const nextZ = Math.round((pt.z - area.z) / 20) * 20;
            const nextY = clamp(Math.round((pt.y - (drag.offsetY ?? 0)) / 10) * 10, MIN_CARD_Y, MAX_CARD_Y);
            latest.current.onMoveCard(drag.card, nextX, nextZ, nextY);
          }
        }
      }
      reportOrbit();
      request();
    };

    const end = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) gesture = null;

      if (drag?.id === event.pointerId) {
        const p = local(event);
        const wasMoved = drag.moved;
        const cardOpenId = drag.cardOpenId;

        if (drag.mode === "orbit") {
          showPivotRef.current = false;
        }
        if (drag.mode === "lift" || drag.mode === "card") {
          liftingCardRef.current = null;
        }

        if (wasMoved && drag.mode === "pan") {
          if (performance.now() - drag.lastMoveTime < 85 && Math.hypot(drag.velX, drag.velZ) > 90) {
            cam.setInertia(drag.velX * 0.42, drag.velZ * 0.42);
          }
          if (cardOpenId) {
            suppressClickUntil = performance.now() + 260;
          }
        } else if (event.type === "pointerup" && !wasMoved) {
          if (cardOpenId) {
            const scale = cardScales.current.get(cardOpenId) ?? 1;
            const clickedCard = latest.current.world.cards.find((c) => c.id === cardOpenId);
            if (clickedCard) {
              // If clicking a card in another browser while a different browser was filtered, clear filter so it's 100% opaque!
              if (latest.current.selectedTownId && latest.current.selectedTownId !== clickedCard.townId) {
                latest.current.onClearSelection?.();
              }
              if (scale < 0.65) {
                suppressClickUntil = performance.now() + 260;
                cam.focusPoint({ x: clickedCard.x, y: clickedCard.y, z: clickedCard.z });
                latest.current.onFocusCard?.(clickedCard.id);
                reportOrbit();
              } else {
                latest.current.onFocusCard?.(clickedCard.id);
              }
            }
          } else if (drag.mode === "pan") {
            const candidates = latest.current.world.cards
              .map((card) => ({ card, p: cam.project(card) }))
              .filter(({ p: cp }) => cp.visible)
              .sort((a, b) => a.p.depth - b.p.depth);
            const hit = candidates.find(({ p: cp }) => Math.hypot(cp.x - p.x, cp.y - p.y) < 26);
            if (hit) {
              if (latest.current.selectedTownId && latest.current.selectedTownId !== hit.card.townId) {
                latest.current.onClearSelection?.();
              }
              cam.focusPoint({ x: hit.card.x, y: hit.card.y, z: hit.card.z });
              latest.current.onFocusCard?.(hit.card.id);
              reportOrbit();
            } else if (latest.current.selectedTownId || latest.current.focusedCardId) {
              // Plain click on empty space clears browser selection & restores full opacity everywhere!
              cam.stopOrbit();
              latest.current.onClearSelection?.();
              reportOrbit();
            }
          }
        }
        drag = null;
      }
      el.classList.remove("is-navigating");
      save();
      request();
    };

    const wheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest("input,select,textarea,[role=dialog],[role=menu],[data-space-ui]")) {
        return;
      }
      event.preventDefault();
      const p = local(event);
      const beforeYaw = cam.goal.yaw;
      const beforePitch = cam.goal.pitch;

      const action = navigateWheel(cam, event, p.x, p.y);

      // Drive the Danva-style floating cursor gesture / orbit handle widget!
      if (action === "move-in" || action === "move-out") {
        gestureWidget.current?.show(action, p.x, p.y);
      } else if (action === "rotate") {
        flashPivot();
        gestureWidget.current?.show("rotate", p.x, p.y, { dir: Math.sign(beforeYaw - cam.goal.yaw) || 1 });
      } else if (action === "tilt") {
        flashPivot();
        gestureWidget.current?.show("tilt", p.x, p.y, { dir: Math.sign(cam.goal.pitch - beforePitch) || 1 });
      } else if (action === "pan") {
        gestureWidget.current?.show("pan", p.x, p.y, { angle: arrowAngle(-event.deltaX, -event.deltaY) });
      }

      reportOrbit();
      request();
    };

    const keydown = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest("input,select,textarea,[contenteditable=true]")) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();

      if (key === "tab") {
        event.preventDefault();
        latest.current.onStepCard?.(event.shiftKey ? -1 : 1);
        return;
      }
      if (key === " ") {
        if ((event.target as HTMLElement).closest("button")) return;
        event.preventDefault();
        if (cam.orbitActive) {
          cam.stopOrbit();
        } else {
          const sel = latest.current.selectedTownId
            ? latest.current.world.towns.find((t) => t.id === latest.current.selectedTownId)
            : null;
          cam.resumeOrbit(sel ? rectBounds(sel) : undefined);
        }
        reportOrbit();
        request();
        return;
      }
      if (key >= "1" && key <= "9" && !(event.target as HTMLElement).closest("button")) {
        event.preventDefault();
        latest.current.onSelectHotkey?.(Number(key) - 1);
        return;
      }
      if (key === "0" || key === "home") {
        if ((event.target as HTMLElement).closest("button")) return;
        event.preventDefault();
        latest.current.onResetAll?.();
        return;
      }
      if (key === "escape") {
        keys.clear();
        drag = null;
        if (cam.orbitActive || latest.current.selectedTownId || latest.current.focusedCardId) {
          event.preventDefault();
          latest.current.onResetAll?.();
        }
        return;
      }
      if (
        ["w", "a", "s", "d", "q", "e", "r", "f", "shift", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(
          key,
        )
      ) {
        if ((event.target as HTMLElement).closest("button")) return;
        keys.add(key);
        event.preventDefault();
        request();
        return;
      }
      if (key === "+" || key === "=") {
        cam.moveAt(cam.width / 2, cam.height / 2, 1.2);
        event.preventDefault();
        request();
        return;
      }
      if (key === "-") {
        cam.moveAt(cam.width / 2, cam.height / 2, -1.2);
        event.preventDefault();
        request();
      }
    };

    const keyup = (event: KeyboardEvent) => {
      keys.delete(event.key.toLowerCase());
    };

    const blur = () => {
      keys.clear();
      drag = null;
      liftingCardRef.current = null;
      showPivotRef.current = false;
      pointers.clear();
      gesture = null;
      el.classList.remove("is-navigating");
    };

    const menu = (event: Event) => event.preventDefault();
    const ro = new ResizeObserver(resize);
    const theme = new MutationObserver(() => {
      readColors();
      request();
    });

    ro.observe(el);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    el.addEventListener("click", captureClick, true);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("keydown", keydown);
    el.addEventListener("keyup", keyup);
    el.addEventListener("contextmenu", menu);
    el.addEventListener("blur", blur);
    window.addEventListener("blur", blur);

    readColors();
    resize();

    return () => {
      window.removeEventListener("blur", blur);
      window.clearTimeout(pivotTimerRef.current);
      disposed = true;
      if (frameId) cancelAnimationFrame(frameId);
      ro.disconnect();
      theme.disconnect();
      skybox?.dispose();
      skyboxRef.current = null;
      save();
      wake.current = () => {};
      syncOrbitRef.current = () => {};
      el.removeEventListener("click", captureClick, true);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("keydown", keydown);
      el.removeEventListener("keyup", keyup);
      el.removeEventListener("contextmenu", menu);
      el.removeEventListener("blur", blur);
    };
  }, [active]);

  const bounds = props.world.bounds;
  const viewMinX = bounds.minX - 240;
  const viewMinZ = bounds.minZ - 240;
  const viewW = bounds.maxX - bounds.minX + 480;
  const viewH = bounds.maxZ - bounds.minZ + 480;

  const focusBounds = (target: Bounds) => {
    camera.current.frame(target);
    syncOrbitRef.current();
    wake.current();
  };

  const handleMinimapClick = (event: React.MouseEvent<SVGSVGElement>) => {
    if ((event.target as HTMLElement).closest("g[data-town-id]")) return;
    const svg = event.currentTarget;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const wx = viewMinX + ((event.clientX - rect.left) / rect.width) * viewW;
    const wz = viewMinZ + ((event.clientY - rect.top) / rect.height) * viewH;
    camera.current.stopOrbit();
    camera.current.goal.x = wx;
    camera.current.goal.z = wz;
    camera.current.goal.y = DEFAULT_TARGET_Y;
    syncOrbitRef.current();
    wake.current();
  };

  return (
    <div
      ref={root}
      className="sky-space-stage"
      tabIndex={0}
      role="region"
      aria-label="PilPod Space map"
      aria-describedby="space-instructions"
    >
      <canvas
        ref={skyboxCanvas}
        className={`sky-space-skybox${props.wallState?.active ? " is-visible" : ""}`}
        aria-hidden="true"
      />
      <canvas ref={canvas} className="sky-space-canvas" aria-hidden="true" />

      <div className="sky-space-layer">
        {props.world.cards.map((card) => (
          <div
            key={card.id}
            ref={(node) => {
              if (node) nodes.current.set(card.id, node);
              else nodes.current.delete(card.id);
            }}
            className="sky-space-card"
            data-space-card={card.id}
            hidden
          >
            <div className="sky-space-card__handle">
              <button
                type="button"
                data-space-drag={card.id}
                aria-label={`Move ${card.kind === "tab" ? card.tab.title : card.item.mediaTitle || card.item.pageTitle} in 3D space`}
                title="Drag to move in 3D (Ctrl+drag keeps flat height)"
                onKeyDown={(event) => {
                  const delta = (
                    { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] } as Record<
                      string,
                      number[]
                    >
                  )[event.key];
                  const area = props.world.areas.find((a) => a.id === card.areaId);
                  if (delta && area) {
                    event.preventDefault();
                    event.stopPropagation();
                    props.onMoveCard(card, card.x - area.x + delta[0], card.z - area.z + delta[1], card.y);
                  }
                }}
              >
                <IconGrip />
              </button>
              <button
                type="button"
                className={`sky-space-card__lift${Math.round(card.y) !== CARD_Y ? " is-elevated" : ""}`}
                data-space-lift={card.id}
                aria-label={`Adjust height of ${card.kind === "tab" ? card.tab.title : card.item.mediaTitle || card.item.pageTitle}`}
                title="Drag up / down to adjust card height · Double-click to reset height"
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  const area = props.world.areas.find((a) => a.id === card.areaId);
                  if (area) props.onMoveCard(card, card.x - area.x, card.z - area.z, CARD_Y);
                }}
                onKeyDown={(event) => {
                  const area = props.world.areas.find((a) => a.id === card.areaId);
                  if (!area) return;
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    event.stopPropagation();
                    const nextY = clamp(card.y + (event.key === "ArrowUp" ? 20 : -20), MIN_CARD_Y, MAX_CARD_Y);
                    props.onMoveCard(card, card.x - area.x, card.z - area.z, nextY);
                  }
                }}
              >
                ↕ {Math.round(card.y)}
              </button>
            </div>
            {props.renderCard(card)}
          </div>
        ))}

        {props.world.towns.map((town) => (
          <div
            key={town.id}
            ref={(node) => {
              if (node) signs.current.set(`town:${town.id}`, node);
              else signs.current.delete(`town:${town.id}`);
            }}
            className="sky-space-town"
            hidden
          >
            {props.renderTown(town)}
          </div>
        ))}

        {props.world.areas.map((area) => (
          <div
            key={area.id}
            ref={(node) => {
              if (node) signs.current.set(`area:${area.id}`, node);
              else signs.current.delete(`area:${area.id}`);
            }}
            className="sky-space-area"
            hidden
          >
            {props.renderArea(area)}
          </div>
        ))}
      </div>

      {/* Danva-inspired Floating Move In/Out, Pan, Pin & Hover-to-Orbit/Tilt Widget */}
      <SpaceGestureWidget
        ref={gestureWidget}
        onOrbit={(dx, dy) => {
          camera.current.orbit(dx, dy, false);
          showPivotRef.current = true;
          syncOrbitRef.current();
          wake.current();
        }}
        onOrbitStart={() => {
          showPivotRef.current = true;
          wake.current();
        }}
        onOrbitEnd={() => {
          showPivotRef.current = false;
          wake.current();
        }}
        onStepMove={(notches) => {
          camera.current.moveAt(camera.current.width / 2, camera.current.height / 2, notches);
          syncOrbitRef.current();
          wake.current();
        }}
        onWheel={(event) => {
          const rect = root.current?.getBoundingClientRect();
          const sx = rect ? event.clientX - rect.left : camera.current.width / 2;
          const sy = rect ? event.clientY - rect.top : camera.current.height / 2;
          navigateWheel(camera.current, event, sx, sy);
          syncOrbitRef.current();
          wake.current();
        }}
      />

      {/* Camera Control Pod (Bottom-Right) */}
      <div className="sky-space-controls" data-space-ui>
        <button
          type="button"
          className="sky-btn"
          onClick={() => {
            camera.current.moveAt(camera.current.width / 2, camera.current.height / 2, 1.35);
            wake.current();
          }}
          aria-label="Move in"
          title="Move in (Scroll up or +)"
        >
          +
        </button>
        <output ref={zoomLabel} aria-label="View scale">
          100%
        </output>
        <button
          type="button"
          className="sky-btn"
          onClick={() => {
            camera.current.moveAt(camera.current.width / 2, camera.current.height / 2, -1.35);
            wake.current();
          }}
          aria-label="Move out"
          title="Move out (Scroll down or −)"
        >
          −
        </button>
        <button
          type="button"
          className="sky-btn"
          onClick={() => props.onResetAll?.()}
          title="Fit entire Space (0 or Home)"
        >
          Fit
        </button>
        <button
          type="button"
          className="sky-btn"
          onClick={() => {
            camera.current.setPitch(1.4);
            camera.current.goal.yaw = 0;
            wake.current();
          }}
          title="Top-down tactical view"
        >
          Top
        </button>
        <button
          type="button"
          className="sky-btn"
          onClick={() => {
            camera.current.setPitch(DEFAULT_AERIAL_PITCH);
            wake.current();
          }}
          title="Aerial 3D view"
        >
          Aerial
        </button>
        <button
          type="button"
          className="sky-btn"
          onClick={() => {
            camera.current.setPitch(-0.04);
            wake.current();
          }}
          title="Floor-level 3D view"
        >
          Floor
        </button>
        {props.wallState ? (
          <button
            type="button"
            className={`sky-btn sky-space-walls-btn${wallsMenu || props.wallState.enabled ? " is-active" : ""}`}
            aria-label="Space wall wallpapers"
            aria-expanded={wallsMenu}
            onClick={() => {
              setWallsMenu((open) => {
                if (!open) setHelp(false);
                return !open;
              });
            }}
            title={
              props.wallState.enabled
                ? props.wallState.shape === "dome"
                  ? `360° Dome: ${props.wallState.activeLabel ?? "360° sky environment"}`
                  : `${props.wallState.shape === "cylinder" ? "360° Ring" : "4 Walls"}: ${props.wallState.activeLabel ?? "PilPod wallpapers"} (${props.wallState.fit})`
                : "Space walls: Off (click to choose a 360° sky or wall wallpapers)"
            }
          >
            <IconImage />
          </button>
        ) : null}
        <button
          type="button"
          className={`sky-btn${help ? " is-active" : ""}`}
          aria-label="Navigation help"
          aria-expanded={help}
          onClick={() => {
            setHelp((open) => {
              if (!open) setWallsMenu(false);
              return !open;
            });
          }}
          title="Controls guide"
        >
          ?
        </button>
      </div>

      {/* Space Wallpapers & 360° Environment Popover */}
      {props.wallState ? (
        <div
          className="sky-space-walls-panel"
          hidden={!wallsMenu}
          data-space-ui
          role="dialog"
          aria-label="Space wall wallpapers and 360° environments"
        >
          <div className="sky-space-walls-panel__head">
            <span className="sky-space-walls-panel__title">
              <IconImage />
              Space Walls
            </span>
            <button
              type="button"
              className={`sky-btn sky-space-walls-panel__toggle${props.wallState.enabled ? " is-active" : ""}`}
              onClick={() => props.wallState!.setEnabled(!props.wallState!.enabled)}
              aria-pressed={props.wallState.enabled}
              title={props.wallState.enabled ? "Hide walls & 360° sky" : "Show walls & 360° sky"}
            >
              {props.wallState.enabled ? "On" : "Off"}
            </button>
          </div>

          <div className="sky-space-walls-panel__shapes" role="group" aria-label="Wall shape mode">
            {SPACE_WALL_SHAPE_OPTIONS.map((opt) => {
              const isSelected = props.wallState!.enabled && props.wallState!.shape === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`sky-btn${isSelected ? " is-active" : ""}`}
                  onClick={() => {
                    if (!props.wallState!.enabled) props.wallState!.setEnabled(true);
                    props.wallState!.setShape(opt.id);
                  }}
                  title={opt.title}
                  aria-pressed={isSelected}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="sky-space-walls-panel__sub">
            <span className="sky-space-walls-panel__name" title={props.wallState.activeLabel ?? undefined}>
              {props.wallState.enabled
                ? props.wallState.activeLabel ??
                  (props.wallState.shape === "dome" ? "360° sky" : "PilPod wallpapers")
                : "Walls hidden"}
            </span>
            {props.wallState.enabled ? (
              props.wallState.shape === "dome" ? (
                <span className="sky-space-walls-panel__meta">
                  {props.wallState.domeIsCustom
                    ? "Custom 360°"
                    : props.wallState.domeNames.length > 0
                      ? `${Math.max(1, props.wallState.domeNames.indexOf(props.wallState.domeCurrent ?? "") + 1)} / ${props.wallState.domeNames.length}`
                      : "360°"}
                </span>
              ) : props.wallState.availableCount > 0 ? (
                <span className="sky-space-walls-panel__meta">
                  {props.wallState.shape === "cylinder" ? "360° ring (+1, +2, +3)" : "4 walls (+1, +2, +3)"}
                </span>
              ) : null
            ) : null}
          </div>

          {props.wallState.shape === "dome" ? (
            <>
              {props.wallState.domeNames.length > 0 ? (
                <div className="sky-space-walls-panel__section">
                  <span className="sky-space-walls-panel__label">360° Environments</span>
                  <div
                    className="sky-space-walls-panel__dome-grid"
                    role="listbox"
                    aria-label="360° sky environments"
                  >
                    {props.wallState.domeNames.map((name) => {
                      const selected =
                        props.wallState!.enabled &&
                        !props.wallState!.domeIsCustom &&
                        props.wallState!.domeCurrent === name;
                      const label = prettyWallpaperName(name);
                      return (
                        <button
                          key={name}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`sky-btn sky-space-walls-panel__dome-item${selected ? " is-active" : ""}`}
                          disabled={!props.wallState!.enabled}
                          onClick={() => props.wallState!.selectDome(name)}
                          title={label}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="sky-space-walls-panel__sliders">
                <label className="sky-space-walls-panel__slider">
                  <span className="sky-space-walls-panel__slider-row">
                    <span>Rotate</span>
                    <span>{props.wallState.domeYawDeg}°</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    step={1}
                    value={props.wallState.domeYawDeg}
                    disabled={!props.wallState.enabled}
                    onChange={(e) => props.wallState!.setDomeYawDeg(Number(e.target.value))}
                    onDoubleClick={() => props.wallState!.setDomeYawDeg(0)}
                    title="Rotate 360° panorama horizontally (double-click to reset)"
                  />
                </label>
                <label className="sky-space-walls-panel__slider">
                  <span className="sky-space-walls-panel__slider-row">
                    <span>Horizon</span>
                    <span>
                      {props.wallState.domeHorizonDeg > 0 ? `+${props.wallState.domeHorizonDeg}°` : `${props.wallState.domeHorizonDeg}°`}
                    </span>
                  </span>
                  <input
                    type="range"
                    min={-30}
                    max={30}
                    step={1}
                    value={props.wallState.domeHorizonDeg}
                    disabled={!props.wallState.enabled}
                    onChange={(e) => props.wallState!.setDomeHorizonDeg(Number(e.target.value))}
                    onDoubleClick={() => props.wallState!.setDomeHorizonDeg(0)}
                    title="Shift 360° sky horizon elevation up or down (double-click to reset)"
                  />
                </label>
              </div>

              <div className="sky-space-walls-panel__nav">
                <button
                  type="button"
                  className="sky-btn"
                  onClick={props.wallState.prevDome}
                  disabled={props.wallState.domeNames.length < 2}
                  title="Previous 360° environment"
                  aria-label="Previous 360° environment"
                >
                  <IconSkipBack />
                  Prev
                </button>
                <button
                  type="button"
                  className="sky-btn"
                  onClick={props.wallState.nextDome}
                  disabled={props.wallState.domeNames.length < 2}
                  title="Next 360° environment"
                  aria-label="Next 360° environment"
                >
                  Next
                  <IconSkipForward />
                </button>
                <button
                  type="button"
                  className="sky-btn sky-space-walls-panel__custom"
                  onClick={() => void props.wallState!.pickCustomDome()}
                  title="Load a custom 2:1 equirectangular 360° image from disk"
                >
                  <IconFolderOpen />
                  Custom 360°…
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="sky-space-walls-panel__section">
                <span className="sky-space-walls-panel__label">Wall fit</span>
                <div className="sky-space-walls-panel__fits" role="group" aria-label="Wall wallpaper fit and alignment">
                  {SPACE_WALL_FIT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`sky-btn${props.wallState!.fit === opt.id ? " is-active" : ""}`}
                      disabled={!props.wallState!.enabled}
                      onClick={() => props.wallState!.setFit(opt.id)}
                      title={opt.title}
                      aria-pressed={props.wallState!.fit === opt.id}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sky-space-walls-panel__nav">
                <button
                  type="button"
                  className="sky-btn"
                  onClick={props.wallState.prevWallpaper}
                  disabled={props.wallState.availableCount < 2}
                  title="Previous PilPod wallpaper (updates main view & shifts all 4 walls)"
                  aria-label="Previous PilPod wallpaper"
                >
                  <IconSkipBack />
                  Prev
                </button>
                <button
                  type="button"
                  className="sky-btn"
                  onClick={props.wallState.nextWallpaper}
                  disabled={props.wallState.availableCount < 2}
                  title="Next PilPod wallpaper (updates main view & shifts all 4 walls)"
                  aria-label="Next PilPod wallpaper"
                >
                  Next
                  <IconSkipForward />
                </button>
                {props.onOpenWallpaperSettings ? (
                  <button
                    type="button"
                    className="sky-link sky-space-walls-panel__manage"
                    onClick={() => {
                      setWallsMenu(false);
                      props.onOpenWallpaperSettings?.();
                    }}
                  >
                    Manage…
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* Controls Legend Overlay */}
      <div id="space-instructions" className="sky-space-help" hidden={!help} data-space-ui>
        <span>
          <kbd>Drag</kbd> Pan across space · <kbd>Click empty</kbd> Unselect browser
        </span>
        <span>
          <kbd>Scroll</kbd> Move in / out · Hover floating orb to <kbd>Rotate ↔ / Tilt ↕ / Pin</kbd>
        </span>
        <span>
          <kbd>Right-drag</kbd> Orbit &amp; tilt 3D · Card top <kbd>↕</kbd> adjusts height
        </span>
        <span>
          <kbd>WASD</kbd> Fly · <kbd>Q</kbd>/<kbd>E</kbd> Rotate · <kbd>Shift</kbd> Boost
        </span>
        <span>
          <kbd>Tab</kbd> Hop tabs · <kbd>Space</kbd> Orbit · <kbd>1–9</kbd> Browser · <kbd>Esc</kbd> Unselect
        </span>
      </div>

      {/* Tactical Radar Minimap (Bottom-Left) */}
      <svg
        className="sky-space-minimap"
        data-space-ui
        viewBox={`${viewMinX} ${viewMinZ} ${viewW} ${viewH}`}
        aria-label="Tactical space radar minimap"
        onClick={handleMinimapClick}
      >
        <defs>
          <radialGradient id="sky-radar-cone" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--sky-accent)" stopOpacity="0.45" />
            <stop offset="100%" stopColor="var(--sky-accent)" stopOpacity="0.04" />
          </radialGradient>
        </defs>
        <path ref={fovCone} className="sky-space-minimap__cone" fill="url(#sky-radar-cone)" pointerEvents="none" />
        {props.world.towns.map((town) => {
          const isSelected = props.selectedTownId === town.id;
          return (
            <g
              key={town.id}
              data-town-id={town.id}
              className={isSelected ? "is-selected" : undefined}
              role="button"
              tabIndex={0}
              aria-label={`Fly to and orbit ${town.label}`}
              onClick={(e) => {
                e.stopPropagation();
                if (props.onSelectTownFromMap) props.onSelectTownFromMap(town);
                else focusBounds(rectBounds(town));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (props.onSelectTownFromMap) props.onSelectTownFromMap(town);
                  else focusBounds(rectBounds(town));
                }
              }}
            >
              <title>{`${town.label} (${town.count})`}</title>
              <rect
                x={town.x}
                y={town.z}
                width={town.w}
                height={town.d}
                rx={70}
                fill={`hsl(${town.hue} 60% 55% / ${isSelected ? 0.36 : 0.16})`}
                stroke={`hsl(${town.hue} 70% 58%)`}
                strokeWidth={isSelected ? 42 : 24}
              />
              <text
                x={town.x + town.w / 2}
                y={town.z + town.d / 2}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={Math.min(town.w / 4.5, 200)}
                fill="currentColor"
              >
                {town.label.slice(0, 2).toUpperCase()}
              </text>
            </g>
          );
        })}
        {props.world.cards
          .filter((c) =>
            c.kind === "tab"
              ? c.tab.media?.playbackState === "playing"
              : props.playingTrackKey === `${c.playlist.id}:${c.item.id}`,
          )
          .map((c) => (
            <circle
              key={`live:${c.id}`}
              cx={c.x}
              cy={c.z}
              r={58}
              fill="var(--pilpod-playback-red)"
              pointerEvents="none"
            />
          ))}
        <circle
          ref={marker}
          r={78}
          fill="var(--sky-accent)"
          stroke="var(--pilpod-bg-card)"
          strokeWidth={28}
          pointerEvents="none"
        />
      </svg>
    </div>
  );
});
