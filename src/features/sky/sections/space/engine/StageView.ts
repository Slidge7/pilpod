import { isDormant, subscribeDormancy } from "../../../../../shared/dormant";
import type { SpaceThemeColors } from "../lib/renderer";
import { devMetrics } from "../dev/devMetrics";
import { SpaceWallSkybox } from "../lib/wallSkybox";
import { createPointerMachine, type PointerMachine } from "./input/pointer";
import { arrowAngle } from "./input/wheel";
import {
  AMBIENT_FPS,
  createPowerController,
  orbitFpsForMode,
  type PowerController,
  type PowerMode,
} from "./power";
import { createFrameScheduler, type FrameClock, type FrameScheduler } from "./scheduler";
import type { SpaceDom, SpaceEngine } from "./SpaceEngine";
import type { ScreenRect } from "./plugins/types";
import { SPACE_DEV_TOOLS } from "../dev/devTools";

/**
 * Everything that exists only while the engine draws into a stage: the canvas,
 * skybox, scheduler, power controller and DOM listeners. Created by `attach`,
 * torn down by `detach`.
 */
export class StageView {
  readonly scheduler: FrameScheduler;
  readonly skybox: SpaceWallSkybox | null;
  private readonly power: PowerController;
  private readonly pointer: PointerMachine;
  private readonly cleanups: (() => void)[] = [];
  private readonly ctx: CanvasRenderingContext2D | null;
  private colors: SpaceThemeColors = {
    dark: true,
    grid: "#64748b",
    text: "#64748b",
    accent: "#8b5cf6",
    playing: "#ef4444",
    cardBg: "#1e293b",
  };
  private cssWidth = 0;
  private cssHeight = 0;
  private stageLeft = 0;
  private stageTop = 0;
  private resolution = 1;
  private lastTime = 0;
  private wasMoving = false;
  private currentEvent: Event | null = null;

  constructor(
    private readonly engine: SpaceEngine,
    private readonly dom: SpaceDom,
    clock: FrameClock,
  ) {
    this.ctx = dom.canvas.getContext("2d");
    this.skybox = dom.skyboxCanvas ? new SpaceWallSkybox(dom.skyboxCanvas, () => engine.requestFrame()) : null;
    this.scheduler = createFrameScheduler((time) => this.frame(time), clock);

    const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    const syncDormant = () => this.power.update({ dormant: isDormant() || pageHidden() });

    this.power = createPowerController({
      dormant: isDormant() || pageHidden(),
      sectionActive: true,
      focused: typeof document === "undefined" || document.hasFocus(),
      moving: false,
    });
    const applyMode = (mode: PowerMode) => {
      this.scheduler.setFrozen(mode === "frozen");
      if (mode === "frozen") {
        this.lastTime = 0;
      } else {
        this.scheduler.setAmbientFps(AMBIENT_FPS[mode]);
        const orbitFps = orbitFpsForMode(mode, engine.backgroundOrbit, engine.backgroundOrbitFps);
        this.scheduler.setOrbitFps(orbitFps);
        if (orbitFps === 0) this.lastTime = 0;
      }
      engine.setPowerMode(mode);
    };
    applyMode(this.power.mode());
    this.cleanups.push(this.power.subscribe(applyMode));
    this.cleanups.push(subscribeDormancy(syncDormant));
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", syncDormant);
      this.cleanups.push(() => document.removeEventListener("visibilitychange", syncDormant));
    }
    if (SPACE_DEV_TOOLS) this.cleanups.push(devMetrics.subscribeDomCards(() => engine.requestFrame()));

    this.pointer = createPointerMachine({
      focusStage: () => dom.stage.focus({ preventScroll: true }),
      capture: (id) => {
        this.currentEvent?.preventDefault();
        try {
          dom.stage.setPointerCapture(id);
        } catch {
          /* synthetic events cannot be captured */
        }
      },
      setNavigating: (on) => dom.stage.classList.toggle("is-navigating", on),
      showPivot: (on) => engine.setPivotVisible(on),
      startCardDrag: (cardId, mode, at) => engine.beginCardDrag(cardId, mode, at),
      dragCard: (at, start, flat) => engine.dragCardTo(at, start, flat),
      endCardDrag: () => engine.endCardDrag(),
      pan: (from, to) => {
        const cam = engine.camera;
        const x = cam.goal.x;
        const z = cam.goal.z;
        cam.panGround(from.x, from.y, to.x, to.y);
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        if (dx || dy) dom.gesture.current?.show("pan", to.x, to.y, { angle: arrowAngle(dx, dy) });
        return { dx: cam.goal.x - x, dz: cam.goal.z - z };
      },
      orbit: (dx, dy, at) => {
        engine.camera.orbit(dx, dy, false);
        engine.setPivotVisible(true);
        if (Math.abs(dy) > Math.abs(dx)) dom.gesture.current?.show("tilt", at.x, at.y, { dir: Math.sign(-dy) || 1 });
        else if (dx !== 0) dom.gesture.current?.show("rotate", at.x, at.y, { dir: Math.sign(dx) || 1 });
      },
      moveAlong: (origin, notches, at) => {
        if (engine.camera.moveAt(origin.x, origin.y, notches) && notches !== 0) {
          dom.gesture.current?.show(notches > 0 ? "move-in" : "move-out", at.x, at.y);
        }
      },
      pinch: (from, to) => {
        const cam = engine.camera;
        cam.panGround(from.x, from.y, to.x, to.y);
        if (from.distance > 8) cam.moveAt(to.x, to.y, Math.log(to.distance / from.distance) * 5);
      },
      inertia: (vx, vz) => engine.camera.setInertia(vx, vz),
      clickCard: (cardId) => engine.clickCard(cardId, clock.now()),
      tap: (at) => engine.tap(at),
      suppressClicks: (ms) => engine.suppressClicks(clock.now() + ms),
      changed: () => engine.cameraChanged(),
      ended: () => {
        engine.saveCamera();
        engine.requestFrame();
      },
    });

    this.listen();
    this.readColors();
    this.resize();
  }

  private listen(): void {
    const { stage } = this.dom;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window,
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions | boolean,
    ) => {
      const listener = handler as EventListener;
      target.addEventListener(type, listener, options);
      this.cleanups.push(() => target.removeEventListener(type, listener, options));
    };
    const local = (event: { clientX: number; clientY: number }) => {
      const rect = stage.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    const now = () => performance.now();
    const engine = this.engine;

    on(
      stage,
      "click",
      (event) => {
        if (!engine.shouldSuppressClick(now())) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
    on(stage, "pointerdown", (event) => {
      this.currentEvent = event;
      this.pointer.down({
        id: event.pointerId,
        ...local(event),
        button: event.button,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        target: engine.classifyTarget(event.target as Element),
        time: now(),
      });
      this.currentEvent = null;
    });
    on(stage, "pointermove", (event) => {
      this.pointer.move({
        id: event.pointerId,
        ...local(event),
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        time: now(),
      });
    });
    const end = (event: PointerEvent) => {
      this.pointer.up({ id: event.pointerId, ...local(event), cancelled: event.type === "pointercancel", time: now() });
    };
    on(stage, "pointerup", end);
    on(stage, "pointercancel", end);
    on(
      stage,
      "wheel",
      (event) => {
        if ((event.target as Element).closest("input,select,textarea,[role=dialog],[role=menu],[data-space-ui]")) {
          return;
        }
        event.preventDefault();
        engine.wheel(event, local(event), this.dom.gesture.current);
      },
      { passive: false },
    );
    on(stage, "keydown", (event) => {
      const target = event.target as Element;
      const handled = engine.handleStageKey(
        event,
        {
          onStage: target === stage,
          inField: !!target.closest("input,select,textarea,[contenteditable=true]"),
          onButton: !!target.closest("button"),
        },
        () => this.pointer.reset(),
      );
      if (handled) event.preventDefault();
    });
    on(stage, "keyup", (event) => engine.releaseKey(event.key));
    on(stage, "contextmenu", (event) => event.preventDefault());

    const blur = () => {
      engine.releaseAll();
      this.pointer.reset();
    };
    on(stage, "blur", blur);
    if (typeof window !== "undefined") {
      on(window, "blur", () => {
        blur();
        this.power.update({ focused: false });
      });
      on(window, "focus", () => this.power.update({ focused: true }));
      const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
      if (motion?.addEventListener) {
        const changed = () => engine.setReducedMotion(motion.matches);
        motion.addEventListener("change", changed);
        this.cleanups.push(() => motion.removeEventListener("change", changed));
      }
    }

    if (typeof ResizeObserver !== "undefined") {
      const resize = new ResizeObserver(() => this.resize());
      resize.observe(stage);
      this.cleanups.push(() => resize.disconnect());
    }
    if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
      const theme = new MutationObserver(() => {
        this.readColors();
        engine.requestFrame();
      });
      theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
      this.cleanups.push(() => theme.disconnect());
    }
  }

  private readColors(): void {
    if (typeof getComputedStyle !== "function") return;
    const style = getComputedStyle(this.dom.stage);
    this.colors = {
      dark: document.documentElement.classList.contains("dark"),
      grid: style.getPropertyValue("--pilpod-text-muted").trim() || "#64748b",
      text: style.color,
      accent: style.getPropertyValue("--sky-accent").trim() || "#8b5cf6",
      playing: style.getPropertyValue("--pilpod-playback-red").trim() || "#ef4444",
      cardBg: style.getPropertyValue("--pilpod-bg-card").trim() || "#1e293b",
    };
  }

  private pixelRatio(): number {
    const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
    return Math.min(dpr || 1, 2) * this.resolution;
  }

  private sizeBackingStores(): void {
    const ratio = this.pixelRatio();
    const width = Math.round(this.cssWidth * ratio);
    const height = Math.round(this.cssHeight * ratio);
    this.dom.canvas.width = width;
    this.dom.canvas.height = height;
    if (this.dom.skyboxCanvas) {
      this.dom.skyboxCanvas.width = width;
      this.dom.skyboxCanvas.height = height;
      this.skybox?.invalidate?.();
    }
  }

  private resize(): void {
    const rect = this.dom.stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.engine.camera.resize(rect.width, rect.height);
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    this.stageLeft = rect.left;
    this.stageTop = rect.top;
    this.sizeBackingStores();
    this.engine.requestFrame();
  }

  private frame(time: number): void {
    if (!this.ctx) return;
    const workStart = SPACE_DEV_TOOLS ? performance.now() : 0;
    const dt = this.lastTime ? Math.min(0.05, (time - this.lastTime) / 1000) : 1 / 60;
    this.lastTime = time;
    const { moving, orbitingOnly, ambient } = this.engine.renderFrame(
      this.ctx,
      dt,
      time / 1000,
      this.colors,
      this.skybox,
      this.dom,
      (scale) => {
        if (scale !== this.resolution) {
          this.resolution = scale;
          this.sizeBackingStores();
        }
        return this.pixelRatio();
      },
    );

    if (SPACE_DEV_TOOLS) devMetrics.recordFrame(time, performance.now() - workStart);

    // Interactive motion runs at display rate; passive auto-orbit obeys the background
    // orbit policy; the playing pulse runs capped by the power mode.
    this.power.update({ moving });
    if (this.wasMoving && !moving) this.engine.saveCamera();
    this.wasMoving = moving;
    if (moving) {
      this.scheduler.requestFrame(orbitingOnly ? "orbit" : "motion");
    } else if (ambient) {
      this.scheduler.requestFrame("ambient");
    } else {
      this.lastTime = 0;
      this.engine.saveCamera();
    }
  }

  /** The stage's box in the window, as measured on the last resize (no layout read here). */
  stageRect(): ScreenRect | null {
    if (!this.cssWidth || !this.cssHeight) return null;
    return { x: this.stageLeft, y: this.stageTop, width: this.cssWidth, height: this.cssHeight };
  }

  dispose(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.scheduler.dispose();
    this.skybox?.dispose();
  }
}
