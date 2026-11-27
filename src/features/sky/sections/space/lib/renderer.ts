import type { SpaceCamera, Projection } from "./camera";
import { CARD_HEIGHT, CARD_WIDTH, type Point, type SpaceCard, type SpaceTown, type SpaceWorld } from "./layout";
import type { SpaceRoomBounds } from "./wallSkybox";
import { isCardPlaying } from "./playing";
import { FrameProjector, type ScreenXY } from "../engine/world/projector";
import type { SpatialGrid } from "../engine/world/spatialGrid";
import { MAX_DOM_CARDS } from "../engine/render/cardMounts";
import type { MotionValues } from "../engine/motion/cardMotion";

export { MAX_DOM_CARDS };

export type SpaceThemeColors = {
  dark: boolean;
  grid: string;
  text: string;
  accent: string;
  playing: string;
  cardBg: string;
};

/**
 * One card as seen this frame. The renderer reuses these objects every frame: read
 * them during the frame, never keep them.
 */
export type ProjectedCard = {
  card: SpaceCard;
  p: Projection;
  scale: number;
  /** On screen (with a margin): pedestal and tether are drawn. */
  inView: boolean;
  /** Just outside the view or about to be big enough: mount ahead of time. */
  near: boolean;
  /** Shown as a DOM card this frame (within the DOM budget). */
  full: boolean;
  far: boolean;
  matched: boolean;
  dimmed: boolean;
  playing: boolean;
  /** Card motion this frame (engine/motion): 0 to 1, and degrees of lean. */
  glow: number;
  tilt: number;
  /** Sort key: focused, then selected browser, then playing, then nearest. */
  prio: number;
};

export type RenderSceneParams = {
  ctx: CanvasRenderingContext2D;
  cam: SpaceCamera;
  world: SpaceWorld;
  colors: SpaceThemeColors;
  timeSec: number;
  selectedTownId: string | null;
  focusedCardId: string | null;
  liftingCardId?: string | null;
  showPivot?: boolean;
  roomBounds?: SpaceRoomBounds | null;
  matching: ReadonlySet<string> | null;
  playingTrackKey: string | null;
  reducedMotion: boolean;
  /** Cards to consider; without it every card in the world is projected. */
  grid?: SpatialGrid | null;
  /** Has React mounted this card's DOM node? A full card without one is drawn as a mini card. */
  isMounted?: (cardId: string) => boolean;
  /** Bumped by the engine whenever a card moved in place (drag), so cached projections are redone. */
  positionsVersion?: number;
  /** Cards shown in full at most (default MAX_DOM_CARDS); the dev tools can set 0 to measure. */
  domBudget?: number;
  /** The canvas's base transform scale (device pixels per CSS pixel); default 1. */
  pixelRatio?: number;
  /** Per-card motion (lift, scale, glow, tilt); cards without an entry are at rest. */
  motion?: { get(cardId: string): Readonly<MotionValues> | null } | null;
};

/**
 * Keep real interactive DOM cards displayed across almost the entire zoom range!
 * Only fall back to miniature holographic canvas cards when cards shrink below
 * ~22px wide (scale < 0.085) or exceed the DOM budget.
 */
export const FULL_CARD_MIN_SCALE = 0.085;
export const FULL_CARD_MAX_SCALE = 4.2;
export const FAR_CARD_SCALE = 0.24;
/** Cards this far outside the view (px) are mounted ahead of time. */
export const NEAR_MARGIN = 480;
/**
 * A card shown as a DOM card last frame keeps its place against nearer cards by this
 * much depth (world units, ~3 rows of cards). Without it, when more cards are in view
 * than the DOM budget, the cards at the cut-off swap between DOM card and canvas mini
 * card as the camera circles, and every swap mounts or unmounts a TabCard.
 */
export const FULL_CARD_STICKY_DEPTH = 1200;
/** Cards this close to the full-size threshold are mounted ahead of time. */
const NEAR_MIN_SCALE = FULL_CARD_MIN_SCALE * 0.8;
/** Extra px around the view when picking grid cells: covers the near band and the biggest card. */
const GRID_MARGIN = NEAR_MARGIN + CARD_WIDTH * 1.55;

const ISLAND_THICKNESS = 48;
/** Card pedestals: a disc on the floor under each card (world units). */
const PEDESTAL_RADIUS = 24;
const PEDESTAL_Y = 4;
const RING_DASH = [12, 10];

type StarMote = {
  u: number;
  v: number;
  depth: number;
  size: number;
  phase: number;
  hueShift: number;
};

/** Deterministic ambient starfield / sky motes — zero per-frame allocation. */
const STARFIELD: readonly StarMote[] = Array.from({ length: 96 }, (_, i) => {
  const s1 = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  const s2 = Math.sin(i * 269.5 + 183.3) * 43758.5453;
  const s3 = Math.sin(i * 419.2 + 71.9) * 43758.5453;
  const frac = (n: number) => n - Math.floor(n);
  return {
    u: frac(s1),
    v: frac(s2),
    depth: 0.25 + frac(s3) * 0.75,
    size: 0.9 + frac(s1 * 1.7) * 1.9,
    phase: frac(s2 * 2.3) * Math.PI * 2,
    hueShift: (frac(s3 * 3.1) - 0.5) * 60,
  };
});

function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly ScreenXY[], count: number) {
  if (count < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < count; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Draw a crisp miniature holographic card silhouette ONLY when zoomed ultra-far
 * out (scale < 0.085) so cards never abruptly collapse into crude dots.
 */
function drawMiniHoloCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  playing: boolean,
  alpha: number,
  colors: SpaceThemeColors,
  hueColors: HueColors,
) {
  const w = Math.max(14, CARD_WIDTH * scale);
  const h = Math.max(14, CARD_HEIGHT * scale);
  const left = x - w / 2;
  const top = y - h / 2;

  // The caller saves and restores the context around all cards.
  ctx.globalAlpha = alpha;
  drawRoundedRect(ctx, left, top, w, h, Math.max(2, w * 0.12));
  ctx.fillStyle = colors.dark ? "rgba(22, 27, 42, 0.92)" : "rgba(255, 255, 255, 0.94)";
  ctx.fill();
  ctx.strokeStyle = playing ? colors.playing : hueColors.miniStroke;
  ctx.lineWidth = playing ? 1.8 : 1.1;
  ctx.stroke();

  // Miniature thumbnail header band.
  const thumbH = h * 0.56;
  drawRoundedRect(ctx, left + 1.5, top + 1.5, w - 3, Math.max(4, thumbH - 2), Math.max(1.5, w * 0.08));
  ctx.fillStyle = playing ? `rgba(239, 68, 68, 0.55)` : hueColors.miniBand;
  ctx.fill();

  // Subtle title strip beneath thumbnail.
  if (h >= 18) {
    ctx.fillStyle = colors.dark ? "rgba(226, 232, 240, 0.55)" : "rgba(51, 65, 85, 0.45)";
    ctx.fillRect(left + w * 0.14, top + thumbH + h * 0.11, w * 0.68, Math.max(1.5, h * 0.08));
  }
}

/** Colour strings one card hue needs, per theme. */
type HueColors = { accent: string; miniStroke: string; miniBand: string };

function drawTargetReticle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  hue: number,
  timeSec: number,
  reducedMotion: boolean,
) {
  const pulse = reducedMotion ? 0 : Math.sin(timeSec * 4) * 3;
  const pad = 10 + pulse;
  const left = x - w / 2 - pad;
  const top = y - h / 2 - pad;
  const right = x + w / 2 + pad;
  const bottom = y + h / 2 + pad;
  const arm = Math.max(12, Math.min(28, w * 0.16));

  ctx.save();
  ctx.strokeStyle = `hsl(${hue}, 90%, 66%)`;
  ctx.shadowColor = `hsl(${hue}, 90%, 62%)`;
  ctx.shadowBlur = 12;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  // Top-left
  ctx.moveTo(left, top + arm);
  ctx.lineTo(left, top);
  ctx.lineTo(left + arm, top);
  // Top-right
  ctx.moveTo(right - arm, top);
  ctx.lineTo(right, top);
  ctx.lineTo(right, top + arm);
  // Bottom-right
  ctx.moveTo(right, bottom - arm);
  ctx.lineTo(right, bottom);
  ctx.lineTo(right - arm, bottom);
  // Bottom-left
  ctx.moveTo(left + arm, bottom);
  ctx.lineTo(left, bottom);
  ctx.lineTo(left, bottom - arm);
  ctx.stroke();
  ctx.restore();
}

function drawWarpStreaks(ctx: CanvasRenderingContext2D, cam: SpaceCamera, colors: SpaceThemeColors, timeSec: number) {
  const intensity = Math.min(1, (cam.travelSpeed - 4200) / 9000);
  if (intensity <= 0.02) return;
  const cx = cam.width / 2;
  const cy = cam.height / 2;
  const maxR = Math.hypot(cx, cy);
  ctx.save();
  ctx.strokeStyle = colors.dark
    ? `rgba(167, 139, 250, ${(0.22 * intensity).toFixed(3)})`
    : `rgba(124, 58, 237, ${(0.14 * intensity).toFixed(3)})`;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < 18; i++) {
    const angle = (i / 18) * Math.PI * 2 + Math.sin(i * 4.7) * 0.2;
    const offset = ((timeSec * 3.5 + i * 0.37) % 1) * 0.35;
    const r1 = maxR * (0.55 + offset);
    const r2 = maxR * (0.72 + offset + intensity * 0.2);
    ctx.moveTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
    ctx.lineTo(cx + Math.cos(angle) * r2, cy + Math.sin(angle) * r2);
  }
  ctx.stroke();
  ctx.restore();
}

const point = (): Point => ({ x: 0, y: 0, z: 0 });
const projection = (): Projection => ({ x: 0, y: 0, scale: 0, depth: 0, visible: false });
const setPoint = (p: Point, x: number, y: number, z: number) => {
  p.x = x;
  p.y = y;
  p.z = z;
  return p;
};

/** Gradient kinds cached along a unit line (see `unitLine`). */
const GRADIENT_LIFT = 0;
const GRADIENT_PLAYING = 1;
const GRADIENT_HUE = 2;
const GRADIENT_PYLON = 3;

const alphaIndex = (alpha: number) => (alpha === 1 ? 0 : alpha === 0.52 ? 1 : 2);

/**
 * Draws the whole 3D scene into a 2D canvas and reports, per card, where it is and
 * whether it is shown in full (as a DOM card) this frame.
 *
 * One instance per engine. It keeps its buffers, gradients and last sort between
 * frames: at rest or while only the playing pulse runs, a frame reuses the previous
 * projection and sort, and nothing it draws allocates arrays or gradients
 * (SPACE-32). Only cards in grid cells near the view are projected (SPACE-30).
 */
export class SpaceSceneRenderer {
  readonly projector = new FrameProjector();
  private readonly pool: ProjectedCard[] = [];
  private readonly results: ProjectedCard[] = [];
  private readonly paintOrder: ProjectedCard[] = [];
  private readonly candidates: SpaceCard[] = [];
  /** Ids shown in full by the last projection, and the set being built for this one. */
  private fullIds = new Set<string>();
  private nextFullIds = new Set<string>();
  private readonly towns: SpaceTown[] = [];
  private readonly townDepth = new Map<string, number>();
  private readonly screen: ScreenXY[] = [];
  private readonly ring: ScreenXY[] = [];
  private readonly scratch: Point[] = [point(), point(), point(), point()];
  private readonly ground = projection();
  private readonly tmpA = projection();
  private readonly tmpB = projection();
  private readonly tmpC = projection();
  private readonly playingTowns = new Set<string>();
  private playingFor: { world: SpaceWorld | null; key: string | null } = { world: null, key: null };

  /** Per-hue colour strings for the per-card drawing, built once (see hueColors). */
  private readonly hueColorCache = new Map<number, HueColors>();
  private pixelRatio = 1;
  /** The current card's floor-to-screen mapping (see mapFloorAt). */
  private readonly floorMap = { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 };
  private gradientCtx: CanvasRenderingContext2D | null = null;
  private gradientColors: SpaceThemeColors | null = null;
  private readonly gradients = new Map<number, CanvasGradient>();
  private aura: CanvasGradient | null = null;
  private auraKeyParts = { width: -1, height: -1, hue: -1, dark: false, backdrop: false };

  /** Inputs of the last projection; when all match, the frame reuses it. */
  private last = {
    x: NaN,
    y: NaN,
    z: NaN,
    yaw: NaN,
    pitch: NaN,
    distance: NaN,
    width: NaN,
    height: NaN,
    world: null as SpaceWorld | null,
    selectedTownId: null as string | null,
    focusedCardId: null as string | null,
    matching: null as ReadonlySet<string> | null,
    playingTrackKey: null as string | null,
    grid: null as SpatialGrid | null,
    positionsVersion: -1,
  };

  /** Did the last `render` project and sort the cards again (false: reused the previous frame's)? */
  reprojected = false;

  /** The cards projected last frame, best first. Valid until the next `render`. */
  get projected(): readonly ProjectedCard[] {
    return this.results;
  }

  render(params: RenderSceneParams): readonly ProjectedCard[] {
    const {
      ctx,
      cam,
      world,
      colors,
      timeSec,
      selectedTownId,
      focusedCardId,
      liftingCardId,
      showPivot,
      roomBounds = null,
      playingTrackKey,
      reducedMotion,
      grid = null,
      isMounted,
      positionsVersion = 0,
      pixelRatio = 1,
    } = params;
    this.pixelRatio = pixelRatio;

    if (ctx !== this.gradientCtx || colors !== this.gradientColors) {
      this.gradients.clear();
      this.hueColorCache.clear();
      this.aura = null;
      this.gradientCtx = ctx;
      this.gradientColors = colors;
    }
    const projector = this.projector.update(cam);

    ctx.clearRect(0, 0, cam.width, cam.height);

    const selectedTown = selectedTownId ? (world.towns.find((t) => t.id === selectedTownId) ?? null) : null;

    // 1) Starfield & ambient nebula/sky aura.
    this.drawStarfield(ctx, cam, colors, timeSec, selectedTown?.hue ?? null, reducedMotion, Boolean(roomBounds));

    // 2) Tactical floor grid (bounded cleanly inside the 4 walls when walls are active).
    this.drawTacticalGrid(ctx, cam, world, colors, roomBounds);

    // Which towns have playing media for perimeter pulse (per world and playing track).
    if (this.playingFor.world !== world || this.playingFor.key !== playingTrackKey) {
      this.playingTowns.clear();
      for (const card of world.cards) {
        if (isCardPlaying(card, playingTrackKey)) this.playingTowns.add(card.townId);
      }
      this.playingFor = { world, key: playingTrackKey };
    }

    const reproject = this.needsProjection(params, grid, positionsVersion);
    this.reprojected = reproject;

    // 3) 3D Floating Town Islands sorted back-to-front.
    if (reproject) this.sortTowns(world);
    for (const town of this.towns) {
      const isSelected = selectedTownId === town.id;
      const isDimmed = Boolean(selectedTownId) && !isSelected;
      this.drawFloatingIsland(
        ctx,
        cam,
        town,
        colors,
        timeSec,
        isSelected,
        isDimmed,
        this.playingTowns.has(town.id),
        cam.orbitActive,
        reducedMotion,
      );
    }

    // 4) District pads inside towns.
    for (const area of world.areas) {
      const isParentSelected = selectedTownId === area.townId;
      const isDimmed = Boolean(selectedTownId) && !isParentSelected;
      this.drawDistrictPad(ctx, area, colors, isDimmed, isParentSelected);
    }

    // 5) Project cards and prioritize selected-town / playing / closest cards for full DOM display.
    if (reproject) this.projectCards(params, grid);

    // Draw ground holo-pedestals, light tethers, sonar waves, and ultra-far mini cards back-to-front.
    // One save / restore around every card instead of two per card: each draw below sets
    // the state it uses (alpha, colours, line width), so nothing leaks between cards.
    const paint = this.paintOrder;
    ctx.save();
    for (let i = 0; i < paint.length; i++) {
      const item = paint[i];
      if (!item.inView) continue;
      const { card, p, scale, matched, dimmed, playing } = item;
      const ground = projector.projectInto(setPoint(this.scratch[0], card.x, PEDESTAL_Y, card.z), this.ground);
      if (!ground.visible) continue;
      const shownAsDom = item.full && (!isMounted || isMounted(card.id));

      const baseAlpha = dimmed ? 0.52 : matched ? 1 : 0.28;
      const isLifting = liftingCardId === card.id;
      const hueColors = this.hueColors(card.hue, colors.dark);
      const accentColor = isLifting ? colors.accent : playing ? colors.playing : hueColors.accent;
      ctx.globalAlpha = 1;

      // Glowing vertical energy tether from ground pedestal to floating card base.
      const cardBottomY = p.y + (CARD_HEIGHT * scale) / 2;
      if (ground.y > cardBottomY - 6) {
        const kind = isLifting ? GRADIENT_LIFT : playing ? GRADIENT_PLAYING : GRADIENT_HUE;
        const width = isLifting ? Math.max(2.5, 3.6 * scale) : Math.max(1, Math.min(2.6, 2.2 * scale));
        this.unitLine(
          ctx,
          p.x,
          cardBottomY,
          ground.x,
          ground.y,
          this.tetherGradient(ctx, kind, card.hue, baseAlpha, colors),
          width,
        );

        // Live elevation badge along the tether while adjusting card height!
        if (isLifting) {
          const midX = (p.x + ground.x) / 2 + 12;
          const midY = (cardBottomY + ground.y) / 2;
          const text = `↕ ${Math.round(card.y)}`;
          ctx.save();
          ctx.font = "700 11px system-ui, sans-serif";
          const tw = ctx.measureText(text).width;
          drawRoundedRect(ctx, midX - 6, midY - 10, tw + 12, 20, 6);
          ctx.fillStyle = colors.dark ? "rgba(15, 23, 42, 0.92)" : "rgba(255, 255, 255, 0.95)";
          ctx.fill();
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.fillStyle = colors.accent;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(text, midX, midY + 0.5);
          ctx.restore();
        }
      }

      // Holo-pedestal disc lying on the floor: a circle in world units, drawn as the
      // camera sees it (its shape and tilt follow the floor's perspective).
      const onFloor = this.mapFloorAt(ground, card.x, card.z);
      if (onFloor) {
        ctx.globalAlpha = 0.52 * baseAlpha;
        ctx.fillStyle = accentColor;
        this.traceFloorCircle(ctx, 1);
        ctx.fill();

        // Crisp outer pedestal ring.
        ctx.globalAlpha = 0.78 * baseAlpha;
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = Math.max(1, 1.5 * scale);
        this.traceFloorCircle(ctx, 1.45);
        ctx.stroke();
      }

      // Expanding audio sonar ripples under actively playing cards!
      if (onFloor && playing && !dimmed && !reducedMotion) {
        for (let wave = 0; wave < 2; wave++) {
          const t = (timeSec * 0.75 + wave * 0.5) % 1;
          const rMult = 1.4 + t * 3.8;
          ctx.globalAlpha = (1 - t) * 0.65;
          ctx.strokeStyle = colors.playing;
          ctx.lineWidth = Math.max(1.2, 2.2 * scale);
          this.traceFloorCircle(ctx, rMult);
          ctx.stroke();
        }
      }

      // Mini holographic card: ultra-far (below scale 0.085), over the DOM budget, or
      // not mounted by React yet.
      if (!shownAsDom) {
        drawMiniHoloCard(ctx, p.x, p.y, scale, playing, 0.92 * baseAlpha, colors, hueColors);
      }

      // Target reticle on the focused card.
      if (card.id === focusedCardId && shownAsDom) {
        ctx.globalAlpha = 1;
        drawTargetReticle(ctx, p.x, p.y, CARD_WIDTH * scale, CARD_HEIGHT * scale, card.hue, timeSec, reducedMotion);
      }
    }
    ctx.restore();

    // 6) Crisp 3D orbit pivot crosshair when rotating / tilting via the gimbal widget or right-drag.
    if (showPivot) {
      const pivot = projector.projectInto(
        setPoint(this.scratch[0], cam.current.x, cam.current.y, cam.current.z),
        this.tmpA,
      );
      if (pivot.visible) {
        ctx.save();
        ctx.strokeStyle = colors.accent;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.arc(pivot.x, pivot.y, 11, 0, Math.PI * 2);
        ctx.moveTo(pivot.x - 17, pivot.y);
        ctx.lineTo(pivot.x - 6, pivot.y);
        ctx.moveTo(pivot.x + 6, pivot.y);
        ctx.lineTo(pivot.x + 17, pivot.y);
        ctx.moveTo(pivot.x, pivot.y - 17);
        ctx.lineTo(pivot.x, pivot.y - 6);
        ctx.moveTo(pivot.x, pivot.y + 6);
        ctx.lineTo(pivot.x, pivot.y + 17);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 7) Subtle warp-speed streaks during rapid cross-galaxy jumps.
    if (!reducedMotion && cam.travelSpeed > 4200) {
      drawWarpStreaks(ctx, cam, colors, timeSec);
    }

    return this.results;
  }

  /** True when the camera, the world or anything that changes priority changed. */
  private needsProjection(params: RenderSceneParams, grid: SpatialGrid | null, positionsVersion: number): boolean {
    const { cam, world, selectedTownId, focusedCardId, matching, playingTrackKey } = params;
    const c = cam.current;
    const last = this.last;
    const same =
      last.x === c.x &&
      last.y === c.y &&
      last.z === c.z &&
      last.yaw === c.yaw &&
      last.pitch === c.pitch &&
      last.distance === c.distance &&
      last.width === cam.width &&
      last.height === cam.height &&
      last.world === world &&
      last.selectedTownId === selectedTownId &&
      last.focusedCardId === focusedCardId &&
      last.matching === matching &&
      last.playingTrackKey === playingTrackKey &&
      last.grid === grid &&
      last.positionsVersion === positionsVersion;
    if (same) return false;
    last.x = c.x;
    last.y = c.y;
    last.z = c.z;
    last.yaw = c.yaw;
    last.pitch = c.pitch;
    last.distance = c.distance;
    last.width = cam.width;
    last.height = cam.height;
    last.world = world;
    last.selectedTownId = selectedTownId;
    last.focusedCardId = focusedCardId;
    last.matching = matching;
    last.playingTrackKey = playingTrackKey;
    last.grid = grid;
    last.positionsVersion = positionsVersion;
    return true;
  }

  private sortTowns(world: SpaceWorld): void {
    const towns = this.towns;
    towns.length = 0;
    const depth = this.townDepth;
    depth.clear();
    for (const town of world.towns) {
      towns.push(town);
      depth.set(town.id, this.projector.depth(town.x + town.w / 2, 0, town.z + town.d / 2));
    }
    towns.sort((a, b) => depth.get(b.id)! - depth.get(a.id)!);
  }

  private projectCards(params: RenderSceneParams, grid: SpatialGrid | null): void {
    const { world, selectedTownId, focusedCardId, matching, playingTrackKey } = params;
    const motion = params.motion ?? null;
    const domBudget = params.domBudget ?? MAX_DOM_CARDS;
    const projector = this.projector;
    const { width, height } = projector;

    let cards: readonly SpaceCard[] = world.cards;
    let count = cards.length;
    if (grid) {
      count = grid.queryVisible(projector, GRID_MARGIN, this.candidates);
      cards = this.candidates;
    }

    const results = this.results;
    results.length = 0;
    for (let i = 0; i < count; i++) {
      const card = cards[i];
      let item = this.pool[i];
      if (!item) {
        item = {
          card,
          p: projection(),
          scale: 0,
          inView: false,
          near: false,
          full: false,
          far: false,
          matched: true,
          dimmed: false,
          playing: false,
          glow: 0,
          tilt: 0,
          prio: 0,
        };
        this.pool[i] = item;
      }
      // A lifted card is projected at its height plus the lift; motion also scales it.
      const m = motion ? motion.get(card.id) : null;
      const p =
        m && m.lift !== 0
          ? projector.projectInto(setPoint(this.scratch[3], card.x, card.y + m.lift, card.z), item.p)
          : projector.projectInto(card, item.p);
      const scale = Math.min(1.55, p.scale) * (m ? m.scale : 1);
      item.glow = m ? m.glow : 0;
      item.tilt = m ? m.tilt : 0;
      const cardMargin = CARD_WIDTH * scale;
      const margin = Math.max(240, cardMargin);
      const nearMargin = Math.max(NEAR_MARGIN, cardMargin);
      item.card = card;
      item.scale = scale;
      item.inView = p.visible && p.x > -margin && p.x < width + margin && p.y > -margin && p.y < height + margin;
      item.near =
        p.visible &&
        p.x > -nearMargin &&
        p.x < width + nearMargin &&
        p.y > -nearMargin &&
        p.y < height + nearMargin &&
        scale >= NEAR_MIN_SCALE &&
        p.scale < FULL_CARD_MAX_SCALE;
      item.matched = !matching || matching.has(card.id);
      item.dimmed = Boolean(selectedTownId) && card.townId !== selectedTownId;
      item.playing = isCardPlaying(card, playingTrackKey);
      item.prio =
        (card.id === focusedCardId ? 0 : item.dimmed ? 2 : 1) * 100000 +
        (item.playing ? -2000 : 0) +
        (this.fullIds.has(card.id) ? -FULL_CARD_STICKY_DEPTH : 0) +
        p.depth;
      results.push(item);
    }

    // Sort priority: focused card & selected-town cards first, then playing, then nearest depth.
    results.sort((a, b) => a.prio - b.prio);

    let domCount = 0;
    const nextFull = this.nextFullIds;
    nextFull.clear();
    for (const item of results) {
      const canBeFull =
        item.inView && item.scale >= FULL_CARD_MIN_SCALE && item.p.scale < FULL_CARD_MAX_SCALE && domCount < domBudget;
      if (canBeFull) {
        domCount++;
        nextFull.add(item.card.id);
      }
      item.full = canBeFull;
      item.far = canBeFull && item.scale < FAR_CARD_SCALE;
    }
    this.nextFullIds = this.fullIds;
    this.fullIds = nextFull;

    const paint = this.paintOrder;
    paint.length = 0;
    for (const item of results) paint.push(item);
    paint.sort((a, b) => b.p.depth - a.p.depth);
  }

  // ── Gradients ─────────────────────────────────────────────────────────────────

  /**
   * Stroke a line from (x0, y0) to (x1, y1) with a gradient defined from (0, 0) to
   * (1, 0): the context is rotated and stretched along the line, so one cached
   * gradient serves every line of its colours. Line width is across the line and is
   * not stretched.
   */
  private unitLine(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    gradient: CanvasGradient,
    lineWidth: number,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (length < 0.01) return;
    // translate(x0, y0) on the base transform, then the canvas's own rotate and scale
    // (its trigonometry, so the pixels match), and back to the base transform: no
    // save / restore per line.
    const k = this.pixelRatio;
    ctx.setTransform(k, 0, 0, k, k * x0, k * y0);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.scale(length, 1);
    ctx.strokeStyle = gradient;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(1, 0);
    ctx.stroke();
    ctx.setTransform(k, 0, 0, k, 0, 0);
  }

  /**
   * Map the floor around (x, z) to the screen, for circles lying on the floor: projects
   * the centre's two floor axes (x + PEDESTAL_RADIUS and z + PEDESTAL_RADIUS), which is
   * the projected circle to a very close approximation at pedestal size. False when it
   * is not in front of the camera. One mapping per card, reused by `traceFloorCircle`.
   */
  private mapFloorAt(centre: Projection, x: number, z: number): boolean {
    const ax = this.projector.projectInto(setPoint(this.scratch[1], x + PEDESTAL_RADIUS, PEDESTAL_Y, z), this.tmpB);
    if (!ax.visible) return false;
    const az = this.projector.projectInto(setPoint(this.scratch[2], x, PEDESTAL_Y, z + PEDESTAL_RADIUS), this.tmpC);
    if (!az.visible) return false;
    const k = this.pixelRatio;
    const m = this.floorMap;
    m.a = k * (ax.x - centre.x);
    m.b = k * (ax.y - centre.y);
    m.c = k * (az.x - centre.x);
    m.d = k * (az.y - centre.y);
    m.e = k * centre.x;
    m.f = k * centre.y;
    return true;
  }

  /**
   * Path of a floor circle `radius` pedestal radii wide, through the mapping from
   * `mapFloorAt`. The path is built under the mapping and the base transform is restored
   * before the caller fills or strokes, so line widths stay even.
   */
  private traceFloorCircle(ctx: CanvasRenderingContext2D, radius: number): void {
    const m = this.floorMap;
    const k = this.pixelRatio;
    ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.setTransform(k, 0, 0, k, 0, 0);
  }

  /** Per-hue colour strings, built once per hue and theme instead of every card every frame. */
  private hueColors(hue: number, dark: boolean): HueColors {
    const key = dark ? -1 - hue : hue;
    let entry = this.hueColorCache.get(key);
    if (!entry) {
      entry = {
        accent: `hsl(${hue}, 74%, ${dark ? 62 : 48}%)`,
        miniStroke: `hsl(${hue}, 68%, ${dark ? 62 : 48}%)`,
        miniBand: `hsla(${hue}, 62%, ${dark ? 48 : 58}%, 0.55)`,
      };
      this.hueColorCache.set(key, entry);
    }
    return entry;
  }

  private tetherGradient(
    ctx: CanvasRenderingContext2D,
    kind: number,
    hue: number,
    baseAlpha: number,
    colors: SpaceThemeColors,
  ): CanvasGradient {
    const key = (kind * 1000 + hue) * 4 + alphaIndex(baseAlpha);
    let gradient = this.gradients.get(key);
    if (gradient) return gradient;
    gradient = ctx.createLinearGradient(0, 0, 1, 0);
    if (kind === GRADIENT_LIFT) {
      gradient.addColorStop(0, colors.accent);
      gradient.addColorStop(1, `rgba(167, 139, 250, 0.35)`);
    } else if (kind === GRADIENT_PLAYING) {
      gradient.addColorStop(0, `rgba(239, 68, 68, ${(0.55 * baseAlpha).toFixed(3)})`);
      gradient.addColorStop(1, `rgba(239, 68, 68, ${(0.1 * baseAlpha).toFixed(3)})`);
    } else if (kind === GRADIENT_HUE) {
      gradient.addColorStop(0, `hsla(${hue}, 72%, 60%, ${(0.5 * baseAlpha).toFixed(3)})`);
      gradient.addColorStop(1, `hsla(${hue}, 72%, 60%, ${(0.1 * baseAlpha).toFixed(3)})`);
    } else {
      gradient.addColorStop(0, `hsla(${hue}, 85%, 64%, 0.55)`);
      gradient.addColorStop(1, `hsla(${hue}, 85%, 64%, 0)`);
    }
    this.gradients.set(key, gradient);
    return gradient;
  }

  // ── Scene layers ──────────────────────────────────────────────────────────────

  private drawStarfield(
    ctx: CanvasRenderingContext2D,
    cam: SpaceCamera,
    colors: SpaceThemeColors,
    timeSec: number,
    activeHue: number | null,
    reducedMotion: boolean,
    hasWallpaperBackdrop: boolean,
  ) {
    const { width, height } = cam;
    const glowHue = activeHue ?? 262;

    // Atmospheric radial nebula / sky aura centered softly behind the scene.
    // Kept ultra-subtle when the 3D wallpaper skybox walls are painted so the artwork shines cleanly.
    const auraScale = hasWallpaperBackdrop ? 0.35 : 1;
    const k = this.auraKeyParts;
    if (
      !this.aura ||
      k.width !== width ||
      k.height !== height ||
      k.hue !== glowHue ||
      k.dark !== colors.dark ||
      k.backdrop !== hasWallpaperBackdrop
    ) {
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.38,
        20,
        width * 0.5,
        height * 0.45,
        Math.max(width, height) * 0.72,
      );
      if (colors.dark) {
        grad.addColorStop(0, `hsla(${glowHue}, 75%, 56%, ${(0.14 * auraScale).toFixed(3)})`);
        grad.addColorStop(0.5, `hsla(${(glowHue + 35) % 360}, 65%, 36%, ${(0.06 * auraScale).toFixed(3)})`);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
      } else {
        grad.addColorStop(0, `hsla(${glowHue}, 72%, 62%, ${(0.1 * auraScale).toFixed(3)})`);
        grad.addColorStop(0.55, `hsla(${(glowHue + 30) % 360}, 60%, 72%, ${(0.04 * auraScale).toFixed(3)})`);
        grad.addColorStop(1, "rgba(255, 255, 255, 0)");
      }
      this.aura = grad;
      k.width = width;
      k.height = height;
      k.hue = glowHue;
      k.dark = colors.dark;
      k.backdrop = hasWallpaperBackdrop;
    }
    ctx.fillStyle = this.aura;
    ctx.fillRect(0, 0, width, height);

    // Parallax ambient stars / floating sky dust reacting smoothly to yaw & pitch.
    const moteScale = hasWallpaperBackdrop ? 0.55 : 1;
    const yawNorm = (((cam.current.yaw / (Math.PI * 2)) % 1) + 1) % 1;
    const pitchNorm = cam.current.pitch / 1.5;
    for (let i = 0; i < STARFIELD.length; i++) {
      const s = STARFIELD[i];
      const sx = ((((s.u - yawNorm * s.depth * 1.2) % 1) + 1) % 1) * width;
      const sy = ((((s.v + pitchNorm * s.depth * 0.35) % 1) + 1) % 1) * height * 0.88;
      const twinkle = reducedMotion ? 0.8 : 0.45 + 0.55 * Math.sin(timeSec * (1.1 + s.depth) + s.phase);
      const alpha = (colors.dark ? 0.48 : 0.28) * s.depth * twinkle * moteScale;
      ctx.fillStyle = colors.dark
        ? `hsla(${(glowHue + s.hueShift + 360) % 360}, 70%, 84%, ${alpha.toFixed(3)})`
        : `hsla(${(glowHue + s.hueShift + 360) % 360}, 55%, 48%, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, s.size * s.depth, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** One floor line segment, clipped at the near plane (as `cam.polygon([a, b])`). */
  private segment(
    ctx: CanvasRenderingContext2D,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
  ) {
    const s = this.scratch;
    setPoint(s[0], ax, ay, az);
    setPoint(s[1], bx, by, bz);
    const n = this.projector.polygonInto(s, 2, this.screen);
    if (n < 2) return;
    ctx.moveTo(this.screen[0].x, this.screen[0].y);
    ctx.lineTo(this.screen[1].x, this.screen[1].y);
  }

  private drawTacticalGrid(
    ctx: CanvasRenderingContext2D,
    cam: SpaceCamera,
    world: SpaceWorld,
    colors: SpaceThemeColors,
    roomBounds: SpaceRoomBounds | null,
  ) {
    const bounds = world.bounds;
    const span = roomBounds
      ? roomBounds.width
      : Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ, cam.current.distance * 2.2);
    const spacing = Math.max(400, Math.ceil(span / 18000) * 400);
    const pad = Math.max(1600, spacing * 4);
    const minX = roomBounds
      ? roomBounds.minX
      : Math.floor((Math.min(bounds.minX, cam.current.x - cam.current.distance) - pad) / spacing) * spacing;
    const maxX = roomBounds
      ? roomBounds.maxX
      : Math.ceil((Math.max(bounds.maxX, cam.current.x + cam.current.distance) + pad) / spacing) * spacing;
    const minZ = roomBounds
      ? roomBounds.minZ
      : Math.floor((Math.min(bounds.minZ, cam.current.z - cam.current.distance) - pad) / spacing) * spacing;
    const maxZ = roomBounds
      ? roomBounds.maxZ
      : Math.ceil((Math.max(bounds.maxZ, cam.current.z + cam.current.distance) + pad) / spacing) * spacing;

    const isCircular = Boolean(roomBounds && (roomBounds.shape === "cylinder" || roomBounds.shape === "dome"));
    const cx = roomBounds?.cx ?? 0;
    const cz = roomBounds?.cz ?? 0;
    const radius = roomBounds?.radius ?? 0;
    const radiusSq = radius * radius;

    const gridX = (x: number, y: number) => {
      if (isCircular) {
        const dx = x - cx;
        const rem = radiusSq - dx * dx;
        if (rem <= 0) return;
        const halfChord = Math.sqrt(rem);
        this.segment(ctx, x, y, cz - halfChord, x, y, cz + halfChord);
        return;
      }
      this.segment(ctx, x, y, minZ, x, y, maxZ);
    };

    const gridZ = (z: number, y: number) => {
      if (isCircular) {
        const dz = z - cz;
        const rem = radiusSq - dz * dz;
        if (rem <= 0) return;
        const halfChord = Math.sqrt(rem);
        this.segment(ctx, cx - halfChord, y, z, cx + halfChord, y, z);
        return;
      }
      this.segment(ctx, minX, y, z, maxX, y, z);
    };

    // Clamp line count to stay silky 60fps on massive worlds.
    const stepX = Math.max(spacing, Math.ceil((maxX - minX) / 48 / spacing) * spacing);
    const stepZ = Math.max(spacing, Math.ceil((maxZ - minZ) / 48 / spacing) * spacing);
    const startX = Math.ceil(minX / stepX) * stepX;
    const startZ = Math.ceil(minZ / stepZ) * stepZ;

    ctx.save();
    ctx.strokeStyle = colors.grid;
    ctx.globalAlpha = colors.dark ? 0.13 : 0.1;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x <= maxX; x += stepX) gridX(x, -ISLAND_THICKNESS - 2);
    for (let z = startZ; z <= maxZ; z += stepZ) gridZ(z, -ISLAND_THICKNESS - 2);
    ctx.stroke();

    // Subtle brighter major grid every 4 cells.
    ctx.globalAlpha = colors.dark ? 0.16 : 0.12;
    ctx.strokeStyle = colors.accent;
    ctx.beginPath();
    const majorX = stepX * 4;
    const majorZ = stepZ * 4;
    for (let x = Math.ceil(minX / majorX) * majorX; x <= maxX; x += majorX) gridX(x, -ISLAND_THICKNESS - 1);
    for (let z = Math.ceil(minZ / majorZ) * majorZ; z <= maxZ; z += majorZ) gridZ(z, -ISLAND_THICKNESS - 1);
    ctx.stroke();

    // Crisp floor-edge perimeter where the walls / 360° cylinder / 360° dome meet the floor.
    if (roomBounds) {
      const edgeY = -ISLAND_THICKNESS - 2;
      ctx.globalAlpha = colors.dark ? 0.34 : 0.24;
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (isCircular) {
        const segments = 96;
        for (let i = 0; i < segments; i++) {
          const a0 = (i / segments) * Math.PI * 2;
          const a1 = ((i + 1) / segments) * Math.PI * 2;
          this.segment(
            ctx,
            cx + Math.cos(a0) * radius,
            edgeY,
            cz + Math.sin(a0) * radius,
            cx + Math.cos(a1) * radius,
            edgeY,
            cz + Math.sin(a1) * radius,
          );
        }
      } else {
        this.segment(ctx, minX, edgeY, minZ, maxX, edgeY, minZ);
        this.segment(ctx, maxX, edgeY, minZ, maxX, edgeY, maxZ);
        this.segment(ctx, maxX, edgeY, maxZ, minX, edgeY, maxZ);
        this.segment(ctx, minX, edgeY, maxZ, minX, edgeY, minZ);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Project a quad (four corners) into `this.screen`; returns the point count. */
  private quad(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    x3: number,
    y3: number,
    z3: number,
  ): number {
    const s = this.scratch;
    setPoint(s[0], x0, y0, z0);
    setPoint(s[1], x1, y1, z1);
    setPoint(s[2], x2, y2, z2);
    setPoint(s[3], x3, y3, z3);
    return this.projector.polygonInto(s, 4, this.screen);
  }

  /**
   * Draw a 3D floating island platform with drop-shadow, beveled 3D side skirt walls,
   * illuminated deck, sci-fi tactical corner brackets, and active orbital scanner ring.
   */
  private drawFloatingIsland(
    ctx: CanvasRenderingContext2D,
    cam: SpaceCamera,
    town: SpaceTown,
    colors: SpaceThemeColors,
    timeSec: number,
    isSelected: boolean,
    isDimmed: boolean,
    hasPlaying: boolean,
    orbitActive: boolean,
    reducedMotion: boolean,
  ) {
    const { x, z, w, d, hue } = town;
    const alphaMult = isDimmed ? 0.56 : 1;
    const projector = this.projector;
    const screen = this.screen;
    const T = ISLAND_THICKNESS;

    // 1) Soft floating drop-shadow / underglow below the island.
    const sy = -T - 22;
    let n = this.quad(x - 26, sy, z - 26, x + w + 26, sy, z - 26, x + w + 26, sy, z + d + 26, x - 26, sy, z + d + 26);
    if (n >= 3) {
      tracePoly(ctx, screen, n);
      ctx.fillStyle = isSelected
        ? `hsla(${hue}, 78%, ${colors.dark ? 54 : 46}%, ${(colors.dark ? 0.2 : 0.14) * alphaMult})`
        : colors.dark
          ? `rgba(0, 0, 0, ${0.42 * alphaMult})`
          : `rgba(15, 23, 42, ${0.1 * alphaMult})`;
      ctx.fill();
    }

    // 2) Animated orbital radar ring around the selected hero island.
    if (isSelected) {
      const cx = x + w / 2;
      const cz = z + d / 2;
      const rx = w * 0.56 + 70;
      const rz = d * 0.56 + 70;
      const segments = 48;
      const ring = this.ring;
      let count = 0;
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const p = projector.projectInto(
          setPoint(this.scratch[0], cx + Math.cos(a) * rx, -14, cz + Math.sin(a) * rz),
          this.tmpA,
        );
        if (!p.visible) continue;
        if (ring.length <= count) ring.push({ x: 0, y: 0 });
        ring[count].x = p.x;
        ring[count].y = p.y;
        count++;
      }
      if (count > 8) {
        ctx.save();
        tracePoly(ctx, ring, count);
        ctx.strokeStyle = `hsla(${hue}, 82%, ${colors.dark ? 68 : 50}%, ${orbitActive ? 0.42 : 0.26})`;
        ctx.lineWidth = 2;
        ctx.setLineDash(RING_DASH);
        ctx.lineDashOffset = reducedMotion ? 0 : -timeSec * 28;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3) 3D extruded side skirt walls (only faces visible to camera!).
    const camPos = cam.position;
    const face = (shade: number) => {
      if (n < 3) return;
      tracePoly(ctx, screen, n);
      const lightness = colors.dark ? Math.round(24 * shade) : Math.round(78 * shade);
      ctx.fillStyle = `hsla(${hue}, ${isSelected ? 52 : 34}%, ${lightness}%, ${(colors.dark ? 0.86 : 0.72) * alphaMult})`;
      ctx.fill();
      ctx.strokeStyle = `hsla(${hue}, 64%, ${colors.dark ? 58 : 44}%, ${(isSelected ? 0.65 : 0.32) * alphaMult})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    // South (+Z) wall
    if (camPos.z > z + d) {
      n = this.quad(x, 0, z + d, x + w, 0, z + d, x + w, -T, z + d, x, -T, z + d);
      face(0.72);
    }
    // North (-Z) wall
    if (camPos.z < z) {
      n = this.quad(x + w, 0, z, x, 0, z, x, -T, z, x + w, -T, z);
      face(0.62);
    }
    // East (+X) wall
    if (camPos.x > x + w) {
      n = this.quad(x + w, 0, z + d, x + w, 0, z, x + w, -T, z, x + w, -T, z + d);
      face(0.54);
    }
    // West (-X) wall
    if (camPos.x < x) {
      n = this.quad(x, 0, z, x, 0, z + d, x, -T, z + d, x, -T, z);
      face(0.66);
    }

    // 4) Top deck surface.
    n = this.quad(x, 0, z, x + w, 0, z, x + w, 0, z + d, x, 0, z + d);
    if (n < 3) return;

    tracePoly(ctx, screen, n);
    const deckFillAlpha = (isSelected ? (colors.dark ? 0.16 : 0.12) : colors.dark ? 0.08 : 0.07) * alphaMult;
    ctx.fillStyle = `hsla(${hue}, 62%, ${colors.dark ? 52 : 54}%, ${deckFillAlpha})`;
    ctx.fill();

    // Glowing perimeter rim (pulses gently if playing media or selected).
    const pulse = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(timeSec * 3.2);
    ctx.save();
    tracePoly(ctx, screen, n);
    ctx.strokeStyle =
      hasPlaying && !isDimmed
        ? colors.playing
        : `hsla(${hue}, ${isSelected ? 82 : 58}%, ${colors.dark ? 64 : 46}%, ${(isSelected ? 0.85 : 0.5) * alphaMult})`;
    ctx.lineWidth = isSelected ? 2.6 : 1.75;
    if (isSelected || (hasPlaying && !isDimmed)) {
      ctx.shadowColor = hasPlaying && !isDimmed ? colors.playing : `hsl(${hue}, 82%, 58%)`;
      ctx.shadowBlur = isSelected ? 14 + pulse * 6 : 10;
    }
    ctx.stroke();
    ctx.restore();

    // 5) Tactical corner brackets + subtle corner beacons on selected island.
    const bLen = Math.min(130, w * 0.14, d * 0.14);
    ctx.save();
    ctx.strokeStyle = `hsla(${hue}, 86%, ${colors.dark ? 72 : 44}%, ${(isSelected ? 0.95 : 0.55) * alphaMult})`;
    ctx.lineWidth = isSelected ? 3 : 2;
    ctx.beginPath();
    this.bracket(ctx, x + bLen, z, x, z, x, z + bLen);
    this.bracket(ctx, x + w - bLen, z, x + w, z, x + w, z + bLen);
    this.bracket(ctx, x + w - bLen, z + d, x + w, z + d, x + w, z + d - bLen);
    this.bracket(ctx, x + bLen, z + d, x, z + d, x, z + d - bLen);
    ctx.stroke();

    if (isSelected) {
      // Vertical corner holo-pylons on the active island.
      const gradient = this.tetherGradient(ctx, GRADIENT_PYLON, hue, 1, colors);
      this.pylon(ctx, x, z, gradient);
      this.pylon(ctx, x + w, z, gradient);
      this.pylon(ctx, x + w, z + d, gradient);
      this.pylon(ctx, x, z + d, gradient);
    }
    ctx.restore();
  }

  /** One corner bracket (two arms meeting at the corner), at deck height 2. */
  private bracket(
    ctx: CanvasRenderingContext2D,
    ax: number,
    az: number,
    cx: number,
    cz: number,
    bx: number,
    bz: number,
  ) {
    const s1 = this.projector.projectInto(setPoint(this.scratch[0], ax, 2, az), this.tmpA);
    const sc = this.projector.projectInto(setPoint(this.scratch[1], cx, 2, cz), this.tmpB);
    const s2 = this.projector.projectInto(setPoint(this.scratch[2], bx, 2, bz), this.tmpC);
    if (!s1.visible || !sc.visible || !s2.visible) return;
    ctx.moveTo(s1.x, s1.y);
    ctx.lineTo(sc.x, sc.y);
    ctx.lineTo(s2.x, s2.y);
  }

  private pylon(ctx: CanvasRenderingContext2D, x: number, z: number, gradient: CanvasGradient) {
    const base = this.projector.projectInto(setPoint(this.scratch[0], x, 0, z), this.tmpA);
    const top = this.projector.projectInto(setPoint(this.scratch[1], x, 95, z), this.tmpB);
    if (!base.visible || !top.visible) return;
    this.unitLine(ctx, base.x, base.y, top.x, top.y, gradient, 2.5);
  }

  private drawDistrictPad(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; z: number; w: number; d: number; hue: number },
    colors: SpaceThemeColors,
    isDimmed: boolean,
    isParentSelected: boolean,
  ) {
    const n = this.quad(
      rect.x,
      3,
      rect.z,
      rect.x + rect.w,
      3,
      rect.z,
      rect.x + rect.w,
      3,
      rect.z + rect.d,
      rect.x,
      3,
      rect.z + rect.d,
    );
    if (n < 3) return;
    const alphaMult = isDimmed ? 0.52 : 1;
    tracePoly(ctx, this.screen, n);
    ctx.fillStyle = `hsla(${rect.hue}, 54%, ${colors.dark ? 54 : 52}%, ${(isParentSelected ? 0.13 : 0.08) * alphaMult})`;
    ctx.fill();
    ctx.strokeStyle = `hsla(${rect.hue}, 62%, ${colors.dark ? 64 : 46}%, ${(isParentSelected ? 0.56 : 0.36) * alphaMult})`;
    ctx.lineWidth = isParentSelected ? 1.5 : 1;
    ctx.stroke();
  }
}
