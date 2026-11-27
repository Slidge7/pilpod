import {
  AERIAL_SPEEDS,
  AERIAL_VIEW_PRESETS,
  DEFAULT_AERIAL_PITCH,
  DEFAULT_TARGET_Y,
  MAX_DISTANCE,
  MAX_PITCH,
  MIN_DISTANCE,
  MIN_PITCH,
  SpaceCamera,
  clamp,
  type AerialSpeedId,
  type AerialViewOptions,
  type AerialViewPresetId,
} from "../lib/camera";
import { nextEscapeStep, type EscapeStep } from "../lib/escape";
import {
  MAX_CARD_Y,
  MIN_CARD_Y,
  clampCardPosition,
  rectBounds,
  type Bounds,
  type SpaceCard,
  type SpaceWorld,
} from "../lib/layout";
import { isCardPlaying } from "../lib/playing";
import { SpaceSceneRenderer, type SpaceThemeColors } from "../lib/renderer";
import { SpaceWallSkybox, type SpaceRoomBounds, type SpaceWallSkyboxConfig } from "../lib/wallSkybox";
import { spaceSettings, type SettingsStore } from "../store/settings";
import {
  EMPTY_SELECTION,
  applyIntent,
  clearSelection,
  createSelectionStore,
  focusCard,
  hotkeyTown,
  matchingIds,
  navigableCards,
  reconcile,
  selectAll,
  selectArea,
  selectTown,
  stepTarget,
  toggleTown,
  type SelectionStore,
  type SpaceIntent,
} from "../store/selection";
import { applyFlight, routeStageKey } from "./input/keyboard";
import type { PointerTarget, ScreenPoint } from "./input/pointer";
import { navigateWheel, wheelFeedback, type SpaceWheelInput } from "./input/wheel";
import { CardMounts, MAX_DOM_CARDS, type MountCandidate } from "./render/cardMounts";
import { devMetrics, type FramePhase } from "../dev/devMetrics";
import { sameIds, sameScene } from "./world/sameScene";
import {
  cardScreenRect,
  placeCards,
  placeMinimapCamera,
  placeSigns,
  presentedRect,
  zoomPercent,
  type PresentedCard,
} from "./render/domPlacer";
import { easeInOut, presentationBox, stepPresentation, type Presentation } from "./motion/presentation";
import { browserFrameClock, type FrameClock, type FrameKind } from "./scheduler";
import {
  DEFAULT_BACKGROUND_ORBIT_FPS,
  DEFAULT_BACKGROUND_ORBIT_POLICY,
  type BackgroundOrbitPolicy,
  type PowerMode,
} from "./power";
import { PluginHost } from "./plugins/host";
import { readonlyCamera, type ScreenRect, type SpacePluginFactory } from "./plugins/types";
import { StageView } from "./StageView";
import type { Projection } from "../lib/camera";
import { SpatialGrid } from "./world/spatialGrid";
import { SPACE_DEV_TOOLS } from "../dev/devTools";
import { CardMotion, type MotionValues } from "./motion/cardMotion";
import { motionTarget, type RuleContext } from "./motion/rules";

/**
 * The Space engine: one plain TypeScript object that owns the 3D world, the camera,
 * every frame and all input on the stage. React creates it once per Space section,
 * attaches it to the stage's DOM while the section is shown, and talks to it only
 * through the commands below. React never runs per frame, and nothing here calls
 * React's setState: React reads the selection through `selection.subscribe`.
 *
 * Design: plans/SPACE_ENGINE.md §3–5.
 */

type ElementRef<T> = { readonly current: T | null };

/** Shows the floating gesture orb; implemented by SpaceGestureWidget's handle. */
export type GestureOrb = {
  show: (
    kind: "pan" | "move-in" | "move-out" | "rotate" | "tilt",
    x: number,
    y: number,
    options?: { angle?: number; dir?: number },
  ) => void;
};

/** The stage's DOM, owned by React, handed to the engine on attach. */
export type SpaceDom = {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  skyboxCanvas: HTMLCanvasElement | null;
  /** Card wrappers by card id; kept current by React's ref callbacks. */
  cardNodes: ReadonlyMap<string, HTMLElement>;
  /** Sign wrappers by `town:<id>` / `area:<id>`. */
  signNodes: ReadonlyMap<string, HTMLElement>;
  minimapMarker: ElementRef<SVGCircleElement>;
  minimapCone: ElementRef<SVGPathElement>;
  zoomLabel: ElementRef<HTMLOutputElement>;
  gesture: ElementRef<GestureOrb>;
};

export type SpaceEngineOptions = {
  settings?: SettingsStore;
  clock?: FrameClock;
  /** How continuous auto-circling behaves when the window is visible but unfocused. Default: "full". */
  backgroundOrbit?: BackgroundOrbitPolicy;
  /** FPS cap used when `backgroundOrbit === "throttle"`. Default: 20. */
  backgroundOrbitFps?: number;
};

/** Canvas resolution while the camera moves; full resolution again on the frame it settles. */
const MOVING_RESOLUTION = 0.75;
/** A click near a card's dot (px) focuses it. */
const CARD_HIT_RADIUS = 26;
/** Clicking a card smaller than this flies the camera to it first. */
const SMALL_CARD_SCALE = 0.65;
/** Flying this far (world units) past the selected island unselects it. */
const LEAVE_ISLAND_PAD = 520;

type CardDrag = {
  card: SpaceCard;
  mode: "card" | "lift";
  depth: number;
  startCardY: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  /** Where the drag has put the card (district-relative x/z, absolute y); saved on release. */
  moved: { x: number; z: number; y: number } | null;
};

const prefersReducedMotion = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

export class SpaceEngine {
  readonly camera = new SpaceCamera();
  readonly selection: SelectionStore;
  readonly settings: SettingsStore;
  /** Which cards React mounts as DOM cards (SPACE-29). */
  readonly mounts = new CardMounts();
  /** Per-card lift, scale, glow and tilt, eased toward targets (P4). */
  readonly motion = new CardMotion();
  readonly backgroundOrbit: BackgroundOrbitPolicy;
  readonly backgroundOrbitFps: number;
  private pausedTrackKey: string | null = null;
  private readonly ruleContext: RuleContext = {
    focusedCardId: null,
    selectedTownId: null,
    matching: null,
    playingTrackKey: null,
    pausedTrackKey: null,
  };

  private world: SpaceWorld = { towns: [], areas: [], cards: [], bounds: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 } };
  private playingTrackKey: string | null = null;
  private matching: ReadonlySet<string> | null = null;
  private domBudget = MAX_DOM_CARDS;
  /** Dev tools: start of the part of the frame being timed (see lap). */
  private phaseMark = 0;
  private wallConfig: SpaceWallSkyboxConfig | null = null;
  /** The room the walls were drawn with in the last frame (plugins read it, §4). */
  private room: SpaceRoomBounds | null = null;
  private reducedMotion = prefersReducedMotion();
  private readonly clock: FrameClock;

  private initialized = false;
  private hadCards = false;
  private liftingCardId: string | null = null;
  private cardDrag: CardDrag | null = null;
  private showPivot = false;
  private pivotTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressClicksUntil = 0;
  private readonly cardScales = new Map<string, number>();
  private readonly keys = new Set<string>();
  private readonly renderer = new SpaceSceneRenderer();
  private readonly grid = new SpatialGrid();
  /** Bumped when a card moves in place (drag), so the renderer projects again. */
  private positionsVersion = 0;
  /** React mounted or unmounted card nodes since the last frame placed them. */
  private nodesChanged = true;
  private mountedNodes: ReadonlyMap<string, HTMLElement> | null = null;
  private readonly isMounted = (cardId: string) => this.mountedNodes?.has(cardId) ?? false;
  private readonly mountCandidates: MountCandidate[] = [];
  private readonly tapCards: SpaceCard[] = [];
  private readonly tapProjection: Projection = { x: 0, y: 0, scale: 0, depth: 0, visible: false };

  /** Present only while attached to a stage. */
  private view: StageView | null = null;
  private powerMode: PowerMode = "frozen";
  private presentation: Presentation | null = null;
  private readonly presentedScratch: PresentedCard = { cardId: "", t: 0, box: { x: 0, y: 0, width: 0, height: 0 } };
  private readonly plugins: PluginHost;

  constructor(options: SpaceEngineOptions = {}) {
    this.settings = options.settings ?? spaceSettings();
    this.clock = options.clock ?? browserFrameClock;
    this.backgroundOrbit = options.backgroundOrbit ?? DEFAULT_BACKGROUND_ORBIT_POLICY;
    this.backgroundOrbitFps = Math.max(1, options.backgroundOrbitFps ?? DEFAULT_BACKGROUND_ORBIT_FPS);
    this.selection = createSelectionStore(EMPTY_SELECTION);
    this.plugins = new PluginHost({
      world: () => this.world,
      camera: readonlyCamera(this.camera),
      mode: () => this.powerMode,
      requestFrame: (kind) => this.requestFrame(kind),
      cardRect: (cardId) => this.cardRect(cardId),
      stageRect: () => this.view?.stageRect() ?? null,
      presentCard: (cardId) => this.presentCard(cardId),
      presentedCardId: () => this.presentedCardId(),
      presentBox: () => this.presentBox(),
      room: () => this.room,
    });
    this.selection.subscribe(() => {
      // A presented card goes back into the scene when the focus leaves it (Esc, another card).
      const shown = this.presentation;
      if (shown?.goal === 1 && this.selection.get().focusedCardId !== shown.cardId) this.presentCard(null);
      this.applyMotionRules();
      this.requestFrame();
    });
  }

  // ── Data from React ───────────────────────────────────────────────────────────

  /** New world (browsers, tabs, playlists or saved positions changed). */
  setWorld(world: SpaceWorld): void {
    const start = SPACE_DEV_TOOLS ? performance.now() : 0;
    this.applyWorld(world);
    if (SPACE_DEV_TOOLS) devMetrics.recordTiming("setWorld", performance.now() - start);
  }

  private applyWorld(world: SpaceWorld): void {
    if (world === this.world) return;
    // A live update that moves nothing on screen costs no frame (see sameScene).
    let redraw = !sameScene(this.world, world, this.playingTrackKey);
    this.world = world;
    this.grid.rebuild(world.cards);
    if (this.presentation && !world.cards.some((c) => c.id === this.presentation?.cardId)) {
      this.presentation = null;
    }
    if (this.motion.count) {
      const ids = new Set(world.cards.map((c) => c.id));
      this.motion.retain((id) => ids.has(id));
    }
    // A drag in progress keeps going on the new world's copy of the card.
    const drag = this.cardDrag;
    if (drag) {
      const card = world.cards.find((c) => c.id === drag.card.id);
      if (!card) {
        this.endCardDrag();
      } else {
        drag.card = card;
        if (drag.moved) {
          this.placeDraggedCard(card, drag.moved);
          redraw = true;
        }
      }
    }
    const matching = matchingIds(world, this.selection.get().query);
    if (!sameIds(this.matching, matching)) {
      this.matching = matching;
      redraw = true;
    }
    const { state, reframe } = reconcile(this.selection.get(), world);
    this.selection.set(state);
    this.applyMotionRules();
    if (reframe) this.frame(world.bounds);
    if (redraw) this.requestFrame();
  }

  getWorld(): SpaceWorld {
    return this.world;
  }

  setPlayingTrackKey(key: string | null): void {
    if (key === this.playingTrackKey) return;
    this.playingTrackKey = key;
    this.applyMotionRules();
    this.requestFrame();
  }

  /** The playlist track the player is on while paused (`${playlistId}:${itemId}`), or null. */
  setPausedTrackKey(key: string | null): void {
    if (key === this.pausedTrackKey) return;
    this.pausedTrackKey = key;
    this.applyMotionRules();
  }

  /**
   * Point every card's motion at what its state asks for (engine/motion/rules.ts). Runs
   * when the world, selection, search or player changes, not per frame; cards whose
   * target did not change start nothing.
   */
  private applyMotionRules(): void {
    const sel = this.selection.get();
    const ctx = this.ruleContext;
    ctx.focusedCardId = sel.focusedCardId;
    ctx.selectedTownId = sel.townId;
    ctx.matching = this.matching;
    ctx.playingTrackKey = this.playingTrackKey;
    ctx.pausedTrackKey = this.pausedTrackKey;
    let started = false;
    const cards = this.world.cards;
    for (let i = 0; i < cards.length; i++) {
      if (this.motion.setTarget(cards[i].id, motionTarget(cards[i], ctx))) started = true;
    }
    if (started) this.requestFrame();
  }

  setWalls(config: SpaceWallSkyboxConfig): void {
    this.wallConfig = config;
    this.view?.skybox?.setConfig(config);
    this.requestFrame();
  }

  // ── Camera commands ───────────────────────────────────────────────────────────

  frame(bounds: Bounds = this.world.bounds): void {
    this.camera.frame(bounds);
    this.cameraChanged();
  }

  aerialOrbit(bounds: Bounds, options?: AerialViewOptions): void {
    this.camera.startAerialOrbit(bounds, this.reducedMotion ? { ...options, circling: false } : options);
    this.cameraChanged();
  }

  applyAerialView(bounds: Bounds, options?: AerialViewOptions): void {
    this.camera.applyAerialView(bounds, this.reducedMotion ? { ...options, circling: false } : options);
    this.cameraChanged();
  }

  stopOrbit(): void {
    this.camera.stopOrbit();
    this.cameraChanged();
  }

  /** Circle the selection (or the view) or stop circling: the dock and aerial bar button. */
  toggleOrbit(): void {
    if (this.camera.orbitActive) this.camera.stopOrbit();
    else this.camera.resumeOrbit(this.activeBounds(), this.aerialOptions({ circling: true }));
    this.cameraChanged();
  }

  /** Move in (+) or out (−) from the centre of the view. */
  zoomStep(notches: number): void {
    this.camera.moveAt(this.camera.width / 2, this.camera.height / 2, notches);
    this.cameraChanged();
  }

  /** The camera pod's Top / Aerial / Floor buttons. */
  viewAngle(angle: "top" | "aerial" | "floor"): void {
    if (angle === "top") {
      this.camera.setPitch(1.4);
      this.camera.goal.yaw = 0;
    } else {
      this.camera.setPitch(angle === "aerial" ? DEFAULT_AERIAL_PITCH : -0.04);
    }
    this.requestFrame();
  }

  /** Minimap click on empty space: glide there. */
  flyTo(x: number, z: number): void {
    this.camera.stopOrbit();
    this.camera.goal.x = x;
    this.camera.goal.z = z;
    this.camera.goal.y = DEFAULT_TARGET_Y;
    this.cameraChanged();
  }

  // Gesture orb.
  orbitBy(dx: number, dy: number): void {
    this.camera.orbit(dx, dy, false);
    this.showPivot = true;
    this.cameraChanged();
  }

  setPivotVisible(visible: boolean): void {
    this.showPivot = visible;
    this.requestFrame();
  }

  stepMove(notches: number): void {
    this.zoomStep(notches);
  }

  /** A wheel event from outside the stage (the gesture orb), at stage coordinates. */
  wheelAt(event: SpaceWheelInput, x: number, y: number): void {
    navigateWheel(this.camera, event, x, y);
    this.cameraChanged();
  }

  // ── Selection commands ────────────────────────────────────────────────────────

  /** Bounds of the selected district, else browser, else the whole space. */
  activeBounds(): Bounds {
    const { townId, areaId } = this.selection.get();
    const area = areaId ? this.world.areas.find((a) => a.id === areaId) : undefined;
    if (area) return rectBounds(area);
    const town = townId ? this.world.towns.find((t) => t.id === townId) : undefined;
    return town ? rectBounds(town) : this.world.bounds;
  }

  /** Aerial options from the saved preset, speed and direction, with overrides. */
  aerialOptions(
    overrides: { preset?: AerialViewPresetId; speed?: AerialSpeedId; reverse?: boolean; circling?: boolean } = {},
  ): AerialViewOptions {
    const saved = this.settings.get().aerial;
    const preset =
      AERIAL_VIEW_PRESETS.find((p) => p.id === (overrides.preset ?? saved.preset)) ?? AERIAL_VIEW_PRESETS[2];
    const speed = AERIAL_SPEEDS.find((s) => s.id === (overrides.speed ?? saved.speed)) ?? AERIAL_SPEEDS[1];
    const reverse = overrides.reverse ?? saved.reverse;
    return {
      pitch: preset.pitch,
      zoom: preset.zoom,
      speed: speed.radPerSec * (reverse ? -1 : 1),
      circling: overrides.circling,
    };
  }

  /**
   * Dock, sign and minimap: select a browser and circle it, or unselect it when it is
   * already the selection. With `toggle: false` (hotkeys, intents) it always selects.
   */
  selectTown(townId: string, options: { toggle?: boolean } = {}): void {
    const town = this.world.towns.find((t) => t.id === townId);
    if (!town) return;
    if (options.toggle ?? true) {
      const { state, selected } = toggleTown(this.selection.get(), townId);
      this.selection.set(state);
      if (!selected) {
        this.camera.stopOrbit();
        this.frame(this.world.bounds);
        return;
      }
    } else {
      this.selection.set(selectTown(this.selection.get(), townId));
    }
    this.aerialOrbit(rectBounds(town), this.aerialOptions({ circling: true }));
  }

  /** District label click: select the browser or district and circle it. */
  focusArea(id: string): void {
    if (this.world.towns.some((t) => t.id === id)) {
      this.selectTown(id, { toggle: false });
      return;
    }
    const area = this.world.areas.find((a) => a.id === id);
    if (!area) return;
    this.selection.set(selectArea(this.selection.get(), this.world, id));
    this.aerialOrbit(rectBounds(area), this.aerialOptions({ circling: true }));
  }

  /** 1–9. */
  selectHotkey(index: number): void {
    const townId = hotkeyTown(this.world, index);
    if (townId) this.selectTown(townId, { toggle: false });
  }

  /** Fit, 0, Home, Unselect, the dock's "all": show everything, clear selection and search. */
  selectAll(): void {
    this.selection.set(selectAll(this.selection.get()));
    this.frame(this.world.bounds);
  }

  clearSelection(): void {
    this.selection.set(clearSelection(this.selection.get()));
  }

  /** Focus a card and fly to it. `withTown` also selects its browser. */
  focusCard(card: SpaceCard, options: { withTown?: boolean } = {}): void {
    this.selection.set(focusCard(this.selection.get(), card, options.withTown));
    this.camera.focusPoint({ x: card.x, y: card.y, z: card.z });
    this.cameraChanged();
  }

  /** Cards Tab and the stepper move between. */
  navigableCards(): SpaceCard[] {
    return navigableCards(this.world, this.selection.get(), this.matching);
  }

  /** Tab / Shift+Tab / stepper. False when there is no card to step to. */
  stepCard(dir: 1 | -1): boolean {
    const target = stepTarget(this.navigableCards(), this.selection.get().focusedCardId, dir);
    if (!target) return false;
    this.focusCard(target);
    return true;
  }

  setQuery(query: string): void {
    this.matching = matchingIds(this.world, query);
    this.selection.set({ ...this.selection.get(), query });
  }

  /** Search box Enter: fly to the first match. */
  focusFirstMatch(): void {
    const [first] = this.navigableCards();
    if (first) this.focusCard(first);
  }

  /** The Now Playing button: fly to the first playing card and select its browser. */
  jumpToNowPlaying(): void {
    const first = this.world.cards.find((card) => isCardPlaying(card, this.playingTrackKey));
    if (first) this.focusCard(first, { withTown: true });
  }

  /**
   * Escape: undo one level (search, card focus, selection, circling). Returns what
   * it did so the caller can blur the search box, or null when nothing was undone.
   */
  stepBack(searchFocused: boolean): EscapeStep | null {
    const current = this.selection.get();
    const step = nextEscapeStep({
      search: !!current.query || searchFocused,
      focusedCard: !!current.focusedCardId,
      selection: !!(current.townId || current.areaId),
      orbiting: this.camera.orbitActive,
    });
    if (step === "clear-search") {
      this.setQuery("");
    } else if (step === "clear-focus") {
      this.selection.set({ ...current, focusedCardId: null });
      this.frame(this.activeBounds());
    } else if (step === "clear-selection") {
      this.selection.set({ ...current, townId: null, areaId: null });
      this.frame(this.world.bounds);
    } else if (step === "stop-orbit") {
      this.stopOrbit();
    }
    return step;
  }

  /** Arriving from another Sky section. */
  applyIntent(intent: SpaceIntent): void {
    const { state, focus, orbit } = applyIntent(this.selection.get(), this.world, intent);
    this.matching = matchingIds(this.world, state.query);
    this.selection.set(state);
    if (focus) this.focusCard(focus);
    if (orbit) this.focusArea(orbit);
  }

  chooseAerialPreset(preset: AerialViewPresetId): void {
    this.updateAerial({ preset });
    this.applyAerialView(this.activeBounds(), this.aerialOptions({ circling: this.camera.orbitActive }));
  }

  chooseAerialSpeed(speed: AerialSpeedId): void {
    this.updateAerial({ speed });
    this.applyAerialView(this.activeBounds(), this.aerialOptions({ circling: true }));
  }

  toggleAerialReverse(): void {
    const reverse = !this.settings.get().aerial.reverse;
    this.updateAerial({ reverse });
    this.applyAerialView(this.activeBounds(), this.aerialOptions({ circling: true }));
  }

  /** React committed new card nodes: place them on the next frame. */
  cardsMounted(): void {
    this.nodesChanged = true;
    this.requestFrame();
  }

  /** Save a card's position in its district (x, z relative to the district; y absolute). */
  moveCard(card: SpaceCard, x: number, z: number, y?: number): void {
    this.settings.update((settings) => {
      const resolvedY = y !== undefined ? y : settings.layout[card.id]?.y;
      const entry = resolvedY !== undefined ? { x, y: resolvedY, z } : { x, z };
      return { ...settings, layout: { ...settings.layout, [card.id]: entry } };
    });
  }

  private updateAerial(change: Partial<{ preset: AerialViewPresetId; speed: AerialSpeedId; reverse: boolean }>) {
    this.settings.update((settings) => ({ ...settings, aerial: { ...settings.aerial, ...change } }));
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────────

  /** Start drawing into the stage. Call once per mount; `detach` before attaching again. */
  attach(dom: SpaceDom): void {
    this.detach();
    this.view = new StageView(this, dom, this.clock);
    if (this.wallConfig) this.view.skybox?.setConfig(this.wallConfig);
    this.requestFrame();
  }

  /** Stop drawing and remove every listener. The engine keeps its state for the next attach. */
  detach(): void {
    if (!this.view) return;
    this.saveCamera();
    this.view.dispose();
    this.view = null;
    this.room = null;
    this.setPowerMode("frozen");
    this.keys.clear();
    this.endCardDrag();
  }

  /** Detach and write pending settings. */
  dispose(): void {
    this.detach();
    this.plugins.disposeAll();
    if (this.pivotTimer) clearTimeout(this.pivotTimer);
    this.settings.flush();
  }

  // ── Internals shared with the stage view ───────────────────────────────────

  /** Where a card should ease to (rules.ts decides, SPACE-37). Asks for frames until it settles. */
  setCardMotion(cardId: string, target: Readonly<MotionValues>): void {
    if (this.motion.setTarget(cardId, target)) this.requestFrame();
  }

  /** Ask for a frame (no-op while not attached). */
  requestFrame(kind: FrameKind = "motion"): void {
    this.view?.scheduler.requestFrame(kind);
  }

  // ── Plugins (plans/SPACE_ENGINE.md §4) ─────────────────────────────────────

  /** Add a feature plugin. It lives until the returned function runs or the engine is disposed. */
  addPlugin(factory: SpacePluginFactory): () => void {
    return this.plugins.add(factory);
  }

  /** Ids of the running plugins. For tests and diagnostics. */
  pluginIds(): string[] {
    return this.plugins.ids();
  }

  /** Where a card's DOM card was placed in the last frame (stage px), or null if it is not a DOM card. */
  cardRect(cardId: string): ScreenRect | null {
    if (!this.view) return null;
    const projected = this.renderer.projected;
    for (let i = 0; i < projected.length; i++) {
      const item = projected[i];
      if (item.card.id !== cardId) continue;
      if (!item.full) return null;
      const presented = this.presentedPlacement();
      return presented?.cardId === cardId
        ? presentedRect(item.p.x, item.p.y, item.scale, presented)
        : cardScreenRect(item.p.x, item.p.y, item.scale);
    }
    return null;
  }

  /** The card shown as a DOM card nearest the middle of the stage that passes `accept`, or null. */
  cardNearestCentre(accept: (card: SpaceCard) => boolean = () => true): SpaceCard | null {
    if (!this.view) return null;
    const cx = this.camera.width / 2;
    const cy = this.camera.height / 2;
    let best: SpaceCard | null = null;
    let bestDistance = Infinity;
    for (const item of this.renderer.projected) {
      if (!item.full || !accept(item.card)) continue;
      const distance = (item.p.x - cx) ** 2 + (item.p.y - cy) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = item.card;
      }
    }
    return best;
  }

  // ── Presentation: one card lifted out of the scene (SPACE-43) ─────────────────

  /** Lift a card out of the scene into the presentation box, or put it back (null). */
  presentCard(cardId: string | null): void {
    const current = this.presentation;
    if (cardId === null) {
      if (current && current.goal === 1) {
        current.goal = 0;
        current.settled = false;
        this.requestFrame();
      }
      return;
    }
    if (!this.world.cards.some((c) => c.id === cardId)) return;
    if (current?.cardId === cardId) {
      current.goal = 1;
    } else {
      // Another card was presented: it drops back at once, the new one rises.
      this.presentation = { cardId, progress: 0, goal: 1, settled: false };
      this.nodesChanged = true;
    }
    this.requestFrame();
  }

  presentedCardId(): string | null {
    return this.presentation?.goal === 1 ? this.presentation.cardId : null;
  }

  presentBox(): ScreenRect {
    return presentationBox(this.camera.width, this.camera.height);
  }

  private presentedPlacement(): PresentedCard | null {
    const p = this.presentation;
    if (!p) return null;
    this.presentedScratch.cardId = p.cardId;
    this.presentedScratch.t = easeInOut(p.progress);
    this.presentedScratch.box = this.presentBox();
    return this.presentedScratch;
  }

  /** The current power mode ("frozen" while detached). */
  mode(): PowerMode {
    return this.powerMode;
  }

  /** Called by the stage view on every power-mode change. */
  setPowerMode(mode: PowerMode): void {
    if (mode === this.powerMode) return;
    this.powerMode = mode;
    this.plugins.setMode(mode);
  }

  /** The camera changed outside a frame: mirror circling to the selection, draw. */
  cameraChanged(): void {
    this.syncOrbiting();
    this.requestFrame();
  }

  syncOrbiting(): void {
    const current = this.selection.get();
    if (current.orbiting !== this.camera.orbitActive) {
      this.selection.set({ ...current, orbiting: this.camera.orbitActive });
    }
  }

  saveCamera(): void {
    if (!this.initialized) return;
    const camera = { ...this.camera.goal };
    this.settings.update((settings) => ({ ...settings, camera }));
  }

  flashPivot(): void {
    this.showPivot = true;
    if (this.pivotTimer) clearTimeout(this.pivotTimer);
    this.pivotTimer = setTimeout(() => {
      this.showPivot = false;
      this.requestFrame();
    }, 520);
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    this.requestFrame();
  }

  /** One frame: input, camera, then drawing. Returns what the next frame should be. */
  renderFrame(
    ctx: CanvasRenderingContext2D,
    dt: number,
    timeSec: number,
    colors: SpaceThemeColors,
    skybox: SpaceWallSkybox | null,
    dom: SpaceDom,
    setResolution: (scale: number) => number,
  ): { moving: boolean; orbitingOnly: boolean; ambient: boolean } {
    const cam = this.camera;
    const world = this.world;
    const selection = this.selection.get();

    if (!this.initialized || (!this.hadCards && world.cards.length > 0)) {
      if (!this.initialized) this.restoreCamera(world);
      else cam.frame(world.bounds);
      this.initialized = true;
    }
    this.hadCards = world.cards.length > 0;

    applyFlight(cam, this.keys, dt);
    const cameraMoving = cam.step(dt) || this.keys.size > 0;
    this.syncOrbiting();
    // Card motion: cards that moved are projected again; frames continue only while a
    // card is still easing (reduced motion jumps straight to the target).
    if (this.motion.step(dt, this.reducedMotion)) this.positionsVersion++;
    const presenting = this.stepPresentation(dt, cameraMoving);
    const moving = cameraMoving || this.motion.moving || presenting;

    // Flying well past the selected browser's island unselects it, so cards elsewhere
    // are no longer dimmed.
    if (selection.townId && !cam.orbitActive && !this.cardDrag && !selection.focusedCardId) {
      const town = world.towns.find((t) => t.id === selection.townId);
      const pad = LEAVE_ISLAND_PAD;
      if (
        town &&
        (cam.current.x < town.x - pad ||
          cam.current.x > town.x + town.w + pad ||
          cam.current.z < town.z - pad ||
          cam.current.z > town.z + town.d + pad)
      ) {
        this.clearSelection();
      }
    }

    // Lower resolution only while the camera moves: a card easing alone keeps it sharp.
    const dpr = setResolution(cameraMoving && !this.reducedMotion ? MOVING_RESOLUTION : 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const dev = SPACE_DEV_TOOLS;
    if (dev) this.phaseMark = performance.now();

    const roomBounds = skybox?.hasWalls ? skybox.render(cam, world.bounds, colors.dark, colors.accent) : null;
    this.room = roomBounds;
    if (skybox && !skybox.hasWalls) skybox.clear();
    if (dev) this.lap("walls");

    // Dev tools: "DOM cards off" in the help panel draws every card on the canvas, to
    // tell the WebView's cost for the DOM cards apart from the scene's.
    const domBudget = SPACE_DEV_TOOLS && devMetrics.getDomCardsOff() ? 0 : MAX_DOM_CARDS;
    if (domBudget !== this.domBudget) {
      this.domBudget = domBudget;
      this.positionsVersion++;
    }

    const now = this.selection.get();
    this.mountedNodes = dom.cardNodes;
    const projected = this.renderer.render({
      ctx,
      cam,
      world,
      colors,
      timeSec,
      selectedTownId: now.townId,
      focusedCardId: now.focusedCardId,
      liftingCardId: this.liftingCardId,
      showPivot: this.showPivot,
      roomBounds,
      matching: this.matching,
      playingTrackKey: this.playingTrackKey,
      reducedMotion: this.reducedMotion,
      grid: this.grid,
      isMounted: this.isMounted,
      positionsVersion: this.positionsVersion,
      domBudget,
      pixelRatio: dpr,
      motion: this.motion,
    });
    if (dev) this.lap("scene");

    let ambient = false;
    for (let i = 0; i < projected.length; i++) {
      const item = projected[i];
      if (item.playing && !item.dimmed) ambient = true;
    }
    // Cards only move when the renderer projected again, or when React mounted new nodes.
    if (this.renderer.reprojected || this.nodesChanged) {
      this.nodesChanged = false;
      for (let i = 0; i < projected.length; i++) this.cardScales.set(projected[i].card.id, projected[i].scale);
      placeCards(dom.cardNodes, projected, {
        focusedCardId: now.focusedCardId,
        liftingCardId: this.liftingCardId,
        presented: this.presentedPlacement(),
      });
      if (dev) this.lap("place");
      this.updateMounts(projected);
      if (dev) this.lap("mounts");
    }
    placeSigns(dom.signNodes, cam, world, now.townId);
    placeMinimapCamera(dom.minimapMarker.current, dom.minimapCone.current, cam);
    if (dom.zoomLabel.current) dom.zoomLabel.current.textContent = zoomPercent(cam);
    this.plugins.frame({ dt, time: timeSec, cameraMoving, moving });
    if (dev) this.lap("place");

    const orbitingOnly =
      moving &&
      cam.orbitActive &&
      !cam.isFlying &&
      !this.cardDrag &&
      this.keys.size === 0 &&
      !this.motion.moving &&
      !presenting;

    return { moving, orbitingOnly, ambient: ambient && !this.reducedMotion };
  }

  /** Move the presented card one frame. Returns whether it is still animating. */
  private stepPresentation(dt: number, cameraMoving: boolean): boolean {
    const p = this.presentation;
    if (!p) return false;
    // Once it has arrived with the camera still, moving the camera puts it back.
    if (p.settled && cameraMoving) this.presentCard(null);
    const animating = stepPresentation(p, dt, this.reducedMotion);
    // The presented card's box changes without the scene being projected again.
    this.nodesChanged = true;
    if (!animating && p.goal === 0) {
      this.presentation = null;
    } else if (!animating && !cameraMoving) {
      p.settled = true;
    }
    return animating;
  }

  /** Dev tools: time since the last mark goes to one part of the frame in the help panel's meter. */
  private lap(phase: FramePhase): void {
    const t = performance.now();
    devMetrics.recordPhase(phase, t - this.phaseMark);
    this.phaseMark = t;
  }

  /** Tell React which cards to mount: the full ones first, then the ones just outside the view. */
  private updateMounts(projected: readonly { card: SpaceCard; full: boolean; near: boolean }[]): void {
    const candidates = this.mountCandidates;
    let n = 0;
    const take = (id: string, full: boolean) => {
      let slot = candidates[n];
      if (!slot) {
        slot = { id, full };
        candidates[n] = slot;
      }
      slot.id = id;
      slot.full = full;
      n++;
    };
    for (let i = 0; i < projected.length; i++) if (projected[i].full) take(projected[i].card.id, true);
    for (let i = 0; i < projected.length; i++) {
      if (!projected[i].full && projected[i].near) take(projected[i].card.id, false);
    }
    // A card being dragged stays mounted, wherever it is.
    if (this.cardDrag) take(this.cardDrag.card.id, true);
    this.mounts.update(candidates, n, this.clock.now());
  }

  private restoreCamera(world: SpaceWorld): void {
    const saved = this.settings.get().camera;
    if (saved) {
      this.camera.goal = {
        ...saved,
        pitch: clamp(saved.pitch, MIN_PITCH, MAX_PITCH),
        distance: clamp(saved.distance, MIN_DISTANCE, MAX_DISTANCE),
      };
      this.camera.current = { ...this.camera.goal };
    } else {
      this.camera.frame(world.bounds, true);
    }
  }

  // ── Pointer, wheel and keys (called by the stage view) ───────────────────────

  /** What a pointer press landed on. */
  classifyTarget(target: Element): PointerTarget {
    const lift = target.closest<HTMLElement>("[data-space-lift]");
    if (lift?.dataset.spaceLift) return { kind: "lift", cardId: lift.dataset.spaceLift };
    const grip = target.closest<HTMLElement>("[data-space-drag]");
    if (grip?.dataset.spaceDrag) return { kind: "grip", cardId: grip.dataset.spaceDrag };
    if (target.closest(".sky-card__open")) {
      const id = target.closest<HTMLElement>("[data-space-card]")?.dataset.spaceCard;
      return id ? { kind: "cardOpen", cardId: id } : { kind: "stage" };
    }
    if (target.closest("button,input,select,a,[role=button],[role=dialog],[data-space-ui]")) return { kind: "ui" };
    return { kind: "stage" };
  }

  /** Card drag geometry: begin. */
  beginCardDrag(cardId: string, mode: "card" | "lift", at: ScreenPoint): boolean {
    const card = this.world.cards.find((c) => c.id === cardId);
    if (!card) return false;
    const cam = this.camera;
    const proj = cam.project(card);
    let offsetX = 0;
    let offsetY = 0;
    let offsetZ = 0;
    if (mode === "card") {
      const ground = cam.ground(at.x, at.y, card.y);
      const point = cam.unproject(at.x, at.y, proj.depth);
      offsetX = (ground ? ground.x : point.x) - card.x;
      offsetY = point.y - card.y;
      offsetZ = (ground ? ground.z : point.z) - card.z;
    }
    this.liftingCardId = card.id;
    this.cardDrag = {
      card,
      mode,
      depth: Math.max(mode === "lift" ? 200 : 120, proj.depth),
      startCardY: card.y,
      offsetX,
      offsetY,
      offsetZ,
      moved: null,
    };
    this.requestFrame();
    return true;
  }

  /**
   * Card drag geometry: follow the pointer. Positions snap to 20 (floor) and 10
   * (height). The card moves in memory only; React and the settings see one change,
   * when the drag ends (SPACE-31).
   */
  dragCardTo(at: ScreenPoint, start: ScreenPoint, flat: boolean): void {
    const drag = this.cardDrag;
    if (!drag) return;
    const { card } = drag;
    const area = this.world.areas.find((a) => a.id === card.areaId);
    if (!area) return;
    const cam = this.camera;
    let next: { x: number; z: number; y: number };
    if (drag.mode === "lift") {
      const worldPerPx = drag.depth / Math.max(200, cam.focal);
      const y = clamp(
        Math.round((drag.startCardY - (at.y - start.y) * worldPerPx * 1.15) / 10) * 10,
        MIN_CARD_Y,
        MAX_CARD_Y,
      );
      next = { x: card.x - area.x, z: card.z - area.z, y };
    } else if (flat) {
      const point = cam.ground(at.x, at.y, card.y);
      if (!point) return;
      next = {
        x: Math.round((point.x - drag.offsetX - area.x) / 20) * 20,
        z: Math.round((point.z - drag.offsetZ - area.z) / 20) * 20,
        y: card.y,
      };
    } else {
      const point = cam.unproject(at.x, at.y, drag.depth);
      next = {
        x: Math.round((point.x - area.x) / 20) * 20,
        z: Math.round((point.z - area.z) / 20) * 20,
        y: clamp(Math.round((point.y - drag.offsetY) / 10) * 10, MIN_CARD_Y, MAX_CARD_Y),
      };
    }
    // Saved positions are clamped inside the district; clamp here too so the card
    // does not jump when the drag is saved.
    drag.moved = clampCardPosition(area, next);
    this.placeDraggedCard(card, drag.moved);
  }

  /** Put a dragged card at a district-relative position, in memory. */
  private placeDraggedCard(card: SpaceCard, moved: { x: number; z: number; y: number }): void {
    const area = this.world.areas.find((a) => a.id === card.areaId);
    if (!area) return;
    const x = area.x + moved.x;
    const z = area.z + moved.z;
    if (card.x === x && card.z === z && card.y === moved.y) return;
    card.x = x;
    card.z = z;
    card.y = moved.y;
    this.grid.move(card);
    this.positionsVersion++;
    this.requestFrame();
  }

  /** End a card drag; the card's new position is saved once, here. */
  endCardDrag(): void {
    const drag = this.cardDrag;
    this.liftingCardId = null;
    this.cardDrag = null;
    if (drag?.moved) this.moveCard(drag.card, drag.moved.x, drag.moved.z, drag.moved.y);
    if (drag) this.requestFrame();
  }

  /** A click on a card's open area: focus it; a far (small) card is flown to first. */
  clickCard(cardId: string, now: number): void {
    const card = this.world.cards.find((c) => c.id === cardId);
    if (!card) return;
    // Clicking a card in another browser clears that filter, so it shows at full opacity.
    const { townId } = this.selection.get();
    if (townId && townId !== card.townId) this.clearSelection();
    if ((this.cardScales.get(cardId) ?? 1) < SMALL_CARD_SCALE) {
      this.suppressClicksUntil = now + 260;
      this.focusCard(card);
    } else {
      this.selection.set({ ...this.selection.get(), focusedCardId: card.id });
    }
  }

  /** The nearest card whose dot is under a screen point, looking only at grid cells in view. */
  cardAt(at: ScreenPoint): SpaceCard | null {
    const projector = this.renderer.projector.update(this.camera);
    const count = this.grid.queryVisible(projector, CARD_HIT_RADIUS, this.tapCards);
    let best: SpaceCard | null = null;
    let bestDepth = Infinity;
    for (let i = 0; i < count; i++) {
      const card = this.tapCards[i];
      const p = projector.projectInto(card, this.tapProjection);
      if (!p.visible || p.depth >= bestDepth) continue;
      if (Math.hypot(p.x - at.x, p.y - at.y) < CARD_HIT_RADIUS) {
        best = card;
        bestDepth = p.depth;
      }
    }
    return best;
  }

  /** A click on the stage: the nearest card dot under it, else clear the selection. */
  tap(at: ScreenPoint): void {
    const hit = this.cardAt(at);
    if (hit) {
      const { townId } = this.selection.get();
      if (townId && townId !== hit.townId) this.clearSelection();
      this.focusCard(hit);
      return;
    }
    const current = this.selection.get();
    if (current.townId || current.focusedCardId) {
      this.camera.stopOrbit();
      this.clearSelection();
      this.cameraChanged();
    }
  }

  suppressClicks(until: number): void {
    this.suppressClicksUntil = until;
  }

  shouldSuppressClick(now: number): boolean {
    if (now >= this.suppressClicksUntil) return false;
    this.suppressClicksUntil = 0;
    return true;
  }

  /** A key on the stage. Returns whether it was handled (caller prevents default). */
  handleStageKey(
    event: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
    where: { onStage: boolean; inField: boolean; onButton: boolean },
    cancelPointer: () => void,
  ): boolean {
    const command = routeStageKey({
      key: event.key,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      ...where,
    });
    if (!command) return false;
    switch (command.type) {
      case "step":
        return this.stepCard(command.dir);
      case "toggleOrbit": {
        // Space resumes circling the selected browser (or the view) at the current settings.
        if (this.camera.orbitActive) {
          this.camera.stopOrbit();
        } else {
          const town = this.world.towns.find((t) => t.id === this.selection.get().townId);
          this.camera.resumeOrbit(town ? rectBounds(town) : undefined);
        }
        this.cameraChanged();
        return true;
      }
      case "hotkey":
        this.selectHotkey(command.index);
        return true;
      case "resetAll":
        this.selectAll();
        return true;
      case "cancelGesture":
        this.keys.clear();
        cancelPointer();
        this.endCardDrag();
        return false;
      case "fly":
        this.keys.add(command.key);
        this.requestFrame();
        return true;
      case "zoom":
        this.zoomStep(command.notches);
        return true;
    }
  }

  releaseKey(key: string): void {
    this.keys.delete(key.toLowerCase());
  }

  /** Window or stage lost focus: drop held keys and any drag. */
  releaseAll(): void {
    this.keys.clear();
    this.endCardDrag();
    this.showPivot = false;
  }

  /** A wheel event on the stage at stage coordinates; shows the gesture orb. */
  wheel(event: SpaceWheelInput, at: ScreenPoint, gesture: GestureOrb | null): void {
    const cam = this.camera;
    const yawBefore = cam.goal.yaw;
    const pitchBefore = cam.goal.pitch;
    const action = navigateWheel(cam, event, at.x, at.y);
    const feedback = wheelFeedback(
      action,
      { yawBefore, yawAfter: cam.goal.yaw, pitchBefore, pitchAfter: cam.goal.pitch },
      event,
    );
    if (feedback?.flashPivot) this.flashPivot();
    if (feedback && gesture) {
      if (feedback.kind === "pan") gesture.show("pan", at.x, at.y, { angle: feedback.angle });
      else if (feedback.kind === "rotate" || feedback.kind === "tilt") {
        gesture.show(feedback.kind, at.x, at.y, { dir: feedback.dir });
      } else gesture.show(feedback.kind, at.x, at.y);
    }
    this.cameraChanged();
  }
}
