import type { SpaceCamera, Projection } from "./camera";
import { CARD_HEIGHT, CARD_WIDTH, type Point, type SpaceCard, type SpaceTown, type SpaceWorld } from "./layout";
import type { SpaceRoomBounds } from "./wallSkybox";

export type SpaceThemeColors = {
  dark: boolean;
  grid: string;
  text: string;
  accent: string;
  playing: string;
  cardBg: string;
};

export type ProjectedCard = {
  card: SpaceCard;
  p: Projection;
  scale: number;
  inView: boolean;
  full: boolean;
  far: boolean;
  matched: boolean;
  dimmed: boolean;
  playing: boolean;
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
};

/**
 * Keep real interactive DOM cards displayed across almost the entire zoom range!
 * Only fall back to miniature holographic canvas cards when cards shrink below
 * ~22px wide (scale < 0.085) or exceed the DOM budget.
 */
export const FULL_CARD_MIN_SCALE = 0.085;
export const FULL_CARD_MAX_SCALE = 4.2;
export const FAR_CARD_SCALE = 0.24;
export const MAX_DOM_CARDS = 240;

const ISLAND_THICKNESS = 48;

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

function strokePoly(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[]) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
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

function drawStarfield(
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
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Parallax ambient stars / floating sky dust reacting smoothly to yaw & pitch.
  const moteScale = hasWallpaperBackdrop ? 0.55 : 1;
  const yawNorm = ((cam.current.yaw / (Math.PI * 2)) % 1 + 1) % 1;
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

function drawTacticalGrid(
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

  const drawSegment = (a: Point, b: Point) => {
    const pts = cam.polygon([a, b]);
    if (pts.length < 2) return;
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
  };

  const drawGridX = (x: number, y: number) => {
    if (isCircular) {
      const dx = x - cx;
      const rem = radiusSq - dx * dx;
      if (rem <= 0) return;
      const halfChord = Math.sqrt(rem);
      drawSegment({ x, y, z: cz - halfChord }, { x, y, z: cz + halfChord });
      return;
    }
    drawSegment({ x, y, z: minZ }, { x, y, z: maxZ });
  };

  const drawGridZ = (z: number, y: number) => {
    if (isCircular) {
      const dz = z - cz;
      const rem = radiusSq - dz * dz;
      if (rem <= 0) return;
      const halfChord = Math.sqrt(rem);
      drawSegment({ x: cx - halfChord, y, z }, { x: cx + halfChord, y, z });
      return;
    }
    drawSegment({ x: minX, y, z }, { x: maxX, y, z });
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
  for (let x = startX; x <= maxX; x += stepX) {
    drawGridX(x, -ISLAND_THICKNESS - 2);
  }
  for (let z = startZ; z <= maxZ; z += stepZ) {
    drawGridZ(z, -ISLAND_THICKNESS - 2);
  }
  ctx.stroke();

  // Subtle brighter major grid every 4 cells.
  ctx.globalAlpha = colors.dark ? 0.16 : 0.12;
  ctx.strokeStyle = colors.accent;
  ctx.beginPath();
  const majorX = stepX * 4;
  const majorZ = stepZ * 4;
  for (let x = Math.ceil(minX / majorX) * majorX; x <= maxX; x += majorX) {
    drawGridX(x, -ISLAND_THICKNESS - 1);
  }
  for (let z = Math.ceil(minZ / majorZ) * majorZ; z <= maxZ; z += majorZ) {
    drawGridZ(z, -ISLAND_THICKNESS - 1);
  }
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
        drawSegment(
          { x: cx + Math.cos(a0) * radius, y: edgeY, z: cz + Math.sin(a0) * radius },
          { x: cx + Math.cos(a1) * radius, y: edgeY, z: cz + Math.sin(a1) * radius },
        );
      }
    } else {
      drawSegment({ x: minX, y: edgeY, z: minZ }, { x: maxX, y: edgeY, z: minZ });
      drawSegment({ x: maxX, y: edgeY, z: minZ }, { x: maxX, y: edgeY, z: maxZ });
      drawSegment({ x: maxX, y: edgeY, z: maxZ }, { x: minX, y: edgeY, z: maxZ });
      drawSegment({ x: minX, y: edgeY, z: maxZ }, { x: minX, y: edgeY, z: minZ });
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draw a 3D floating island platform with drop-shadow, beveled 3D side skirt walls,
 * illuminated deck, sci-fi tactical corner brackets, and active orbital scanner ring.
 */
function drawFloatingIsland(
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

  // 1) Soft floating drop-shadow / underglow below the island.
  const shadowPts = cam.polygon([
    { x: x - 26, y: -ISLAND_THICKNESS - 22, z: z - 26 },
    { x: x + w + 26, y: -ISLAND_THICKNESS - 22, z: z - 26 },
    { x: x + w + 26, y: -ISLAND_THICKNESS - 22, z: z + d + 26 },
    { x: x - 26, y: -ISLAND_THICKNESS - 22, z: z + d + 26 },
  ]);
  if (shadowPts.length >= 3) {
    strokePoly(ctx, shadowPts);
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
    const ringPts: { x: number; y: number }[] = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const p = cam.project({ x: cx + Math.cos(a) * rx, y: -14, z: cz + Math.sin(a) * rz });
      if (p.visible) ringPts.push({ x: p.x, y: p.y });
    }
    if (ringPts.length > 8) {
      ctx.save();
      strokePoly(ctx, ringPts);
      ctx.strokeStyle = `hsla(${hue}, 82%, ${colors.dark ? 68 : 50}%, ${orbitActive ? 0.42 : 0.26})`;
      ctx.lineWidth = 2;
      ctx.setLineDash([12, 10]);
      ctx.lineDashOffset = reducedMotion ? 0 : -timeSec * 28;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3) 3D extruded side skirt walls (only faces visible to camera!).
  const camPos = cam.position;
  const faces: { visible: boolean; shade: number; pts: Point[] }[] = [
    {
      // South (+Z) wall
      visible: camPos.z > z + d,
      shade: 0.72,
      pts: [
        { x, y: 0, z: z + d },
        { x: x + w, y: 0, z: z + d },
        { x: x + w, y: -ISLAND_THICKNESS, z: z + d },
        { x, y: -ISLAND_THICKNESS, z: z + d },
      ],
    },
    {
      // North (-Z) wall
      visible: camPos.z < z,
      shade: 0.62,
      pts: [
        { x: x + w, y: 0, z },
        { x, y: 0, z },
        { x, y: -ISLAND_THICKNESS, z },
        { x: x + w, y: -ISLAND_THICKNESS, z },
      ],
    },
    {
      // East (+X) wall
      visible: camPos.x > x + w,
      shade: 0.54,
      pts: [
        { x: x + w, y: 0, z: z + d },
        { x: x + w, y: 0, z },
        { x: x + w, y: -ISLAND_THICKNESS, z },
        { x: x + w, y: -ISLAND_THICKNESS, z: z + d },
      ],
    },
    {
      // West (-X) wall
      visible: camPos.x < x,
      shade: 0.66,
      pts: [
        { x, y: 0, z },
        { x, y: 0, z: z + d },
        { x, y: -ISLAND_THICKNESS, z: z + d },
        { x, y: -ISLAND_THICKNESS, z },
      ],
    },
  ];

  for (const face of faces) {
    if (!face.visible) continue;
    const poly = cam.polygon(face.pts);
    if (poly.length < 3) continue;
    strokePoly(ctx, poly);
    const lightness = colors.dark ? Math.round(24 * face.shade) : Math.round(78 * face.shade);
    ctx.fillStyle = `hsla(${hue}, ${isSelected ? 52 : 34}%, ${lightness}%, ${(colors.dark ? 0.86 : 0.72) * alphaMult})`;
    ctx.fill();
    ctx.strokeStyle = `hsla(${hue}, 64%, ${colors.dark ? 58 : 44}%, ${(isSelected ? 0.65 : 0.32) * alphaMult})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 4) Top deck surface.
  const topPts = cam.polygon([
    { x, y: 0, z },
    { x: x + w, y: 0, z },
    { x: x + w, y: 0, z: z + d },
    { x, y: 0, z: z + d },
  ]);
  if (topPts.length < 3) return;

  strokePoly(ctx, topPts);
  const deckFillAlpha = (isSelected ? (colors.dark ? 0.16 : 0.12) : colors.dark ? 0.08 : 0.07) * alphaMult;
  ctx.fillStyle = `hsla(${hue}, 62%, ${colors.dark ? 52 : 54}%, ${deckFillAlpha})`;
  ctx.fill();

  // Glowing perimeter rim (pulses gently if playing media or selected).
  const pulse = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(timeSec * 3.2);
  ctx.save();
  strokePoly(ctx, topPts);
  ctx.strokeStyle = hasPlaying && !isDimmed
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
  const corners: [Point, Point, Point][] = [
    [{ x: x + bLen, y: 2, z }, { x, y: 2, z }, { x, y: 2, z: z + bLen }],
    [{ x: x + w - bLen, y: 2, z }, { x: x + w, y: 2, z }, { x: x + w, y: 2, z: z + bLen }],
    [{ x: x + w - bLen, y: 2, z: z + d }, { x: x + w, y: 2, z: z + d }, { x: x + w, y: 2, z: z + d - bLen }],
    [{ x: x + bLen, y: 2, z: z + d }, { x, y: 2, z: z + d }, { x, y: 2, z: z + d - bLen }],
  ];
  ctx.save();
  ctx.strokeStyle = `hsla(${hue}, 86%, ${colors.dark ? 72 : 44}%, ${(isSelected ? 0.95 : 0.55) * alphaMult})`;
  ctx.lineWidth = isSelected ? 3 : 2;
  ctx.beginPath();
  for (const [p1, c, p2] of corners) {
    const s1 = cam.project(p1);
    const sc = cam.project(c);
    const s2 = cam.project(p2);
    if (!s1.visible || !sc.visible || !s2.visible) continue;
    ctx.moveTo(s1.x, s1.y);
    ctx.lineTo(sc.x, sc.y);
    ctx.lineTo(s2.x, s2.y);
  }
  ctx.stroke();

  if (isSelected) {
    // Vertical corner holo-pylons on the active island.
    const pylonCorners: Point[] = [
      { x, y: 0, z },
      { x: x + w, y: 0, z },
      { x: x + w, y: 0, z: z + d },
      { x, y: 0, z: z + d },
    ];
    for (const c of pylonCorners) {
      const base = cam.project(c);
      const top = cam.project({ x: c.x, y: 95, z: c.z });
      if (!base.visible || !top.visible) continue;
      const g = ctx.createLinearGradient(base.x, base.y, top.x, top.y);
      g.addColorStop(0, `hsla(${hue}, 85%, 64%, 0.55)`);
      g.addColorStop(1, `hsla(${hue}, 85%, 64%, 0)`);
      ctx.strokeStyle = g;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(top.x, top.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawDistrictPad(
  ctx: CanvasRenderingContext2D,
  cam: SpaceCamera,
  rect: { x: number; z: number; w: number; d: number; hue: number },
  colors: SpaceThemeColors,
  isDimmed: boolean,
  isParentSelected: boolean,
) {
  const pts = cam.polygon([
    { x: rect.x, y: 3, z: rect.z },
    { x: rect.x + rect.w, y: 3, z: rect.z },
    { x: rect.x + rect.w, y: 3, z: rect.z + rect.d },
    { x: rect.x, y: 3, z: rect.z + rect.d },
  ]);
  if (pts.length < 3) return;
  const alphaMult = isDimmed ? 0.52 : 1;
  strokePoly(ctx, pts);
  ctx.fillStyle = `hsla(${rect.hue}, 54%, ${colors.dark ? 54 : 52}%, ${(isParentSelected ? 0.13 : 0.08) * alphaMult})`;
  ctx.fill();
  ctx.strokeStyle = `hsla(${rect.hue}, 62%, ${colors.dark ? 64 : 46}%, ${(isParentSelected ? 0.56 : 0.36) * alphaMult})`;
  ctx.lineWidth = isParentSelected ? 1.5 : 1;
  ctx.stroke();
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
  hue: number,
  playing: boolean,
  alpha: number,
  colors: SpaceThemeColors,
) {
  const w = Math.max(14, CARD_WIDTH * scale);
  const h = Math.max(14, CARD_HEIGHT * scale);
  const left = x - w / 2;
  const top = y - h / 2;

  ctx.save();
  ctx.globalAlpha = alpha;
  drawRoundedRect(ctx, left, top, w, h, Math.max(2, w * 0.12));
  ctx.fillStyle = colors.dark ? "rgba(22, 27, 42, 0.92)" : "rgba(255, 255, 255, 0.94)";
  ctx.fill();
  ctx.strokeStyle = playing ? colors.playing : `hsl(${hue}, 68%, ${colors.dark ? 62 : 48}%)`;
  ctx.lineWidth = playing ? 1.8 : 1.1;
  ctx.stroke();

  // Miniature thumbnail header band.
  const thumbH = h * 0.56;
  drawRoundedRect(ctx, left + 1.5, top + 1.5, w - 3, Math.max(4, thumbH - 2), Math.max(1.5, w * 0.08));
  ctx.fillStyle = playing
    ? `rgba(239, 68, 68, 0.55)`
    : `hsla(${hue}, 62%, ${colors.dark ? 48 : 58}%, 0.55)`;
  ctx.fill();

  // Subtle title strip beneath thumbnail.
  if (h >= 18) {
    ctx.fillStyle = colors.dark ? "rgba(226, 232, 240, 0.55)" : "rgba(51, 65, 85, 0.45)";
    ctx.fillRect(left + w * 0.14, top + thumbH + h * 0.11, w * 0.68, Math.max(1.5, h * 0.08));
  }
  ctx.restore();
}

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

function drawWarpStreaks(
  ctx: CanvasRenderingContext2D,
  cam: SpaceCamera,
  colors: SpaceThemeColors,
  timeSec: number,
) {
  const intensity = Math.min(1, (cam.travelSpeed - 4200) / 9000);
  if (intensity <= 0.02) return;
  const cx = cam.width / 2;
  const cy = cam.height / 2;
  const maxR = Math.hypot(cx, cy);
  ctx.save();
  ctx.strokeStyle = colors.dark ? `rgba(167, 139, 250, ${(0.22 * intensity).toFixed(3)})` : `rgba(124, 58, 237, ${(0.14 * intensity).toFixed(3)})`;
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

/**
 * Render the entire 3D PilPod Space canvas scene and return projected card metadata
 * for synchronized DOM card positioning.
 */
export function renderSpaceScene(params: RenderSceneParams): ProjectedCard[] {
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
    matching,
    playingTrackKey,
    reducedMotion,
  } = params;

  ctx.clearRect(0, 0, cam.width, cam.height);

  const selectedTown = selectedTownId ? world.towns.find((t) => t.id === selectedTownId) ?? null : null;

  // 1) Starfield & ambient nebula/sky aura.
  drawStarfield(ctx, cam, colors, timeSec, selectedTown?.hue ?? null, reducedMotion, Boolean(roomBounds));

  // 2) Tactical floor grid (bounded cleanly inside the 4 walls when walls are active).
  drawTacticalGrid(ctx, cam, world, colors, roomBounds);

  // Compute which towns have playing media for perimeter pulse.
  const playingTowns = new Set<string>();
  for (const card of world.cards) {
    const isPlaying =
      card.kind === "tab"
        ? card.tab.media?.playbackState === "playing"
        : playingTrackKey === `${card.playlist.id}:${card.item.id}`;
    if (isPlaying) playingTowns.add(card.townId);
  }

  // 3) 3D Floating Town Islands sorted back-to-front.
  const sortedTowns = [...world.towns].sort(
    (a, b) =>
      cam.project({ x: b.x + b.w / 2, y: 0, z: b.z + b.d / 2 }).depth -
      cam.project({ x: a.x + a.w / 2, y: 0, z: a.z + a.d / 2 }).depth,
  );
  for (const town of sortedTowns) {
    const isSelected = selectedTownId === town.id;
    const isDimmed = Boolean(selectedTownId) && !isSelected;
    drawFloatingIsland(
      ctx,
      cam,
      town,
      colors,
      timeSec,
      isSelected,
      isDimmed,
      playingTowns.has(town.id),
      cam.orbitActive,
      reducedMotion,
    );
  }

  // 4) District pads inside towns.
  for (const area of world.areas) {
    const isParentSelected = selectedTownId === area.townId;
    const isDimmed = Boolean(selectedTownId) && !isParentSelected;
    drawDistrictPad(ctx, cam, area, colors, isDimmed, isParentSelected);
  }

  // 5) Project cards and prioritize selected-town / playing / closest cards for full DOM display.
  const rawProjected = world.cards.map((card) => {
    const p = cam.project(card);
    const scale = Math.min(1.55, p.scale);
    const margin = Math.max(240, CARD_WIDTH * scale);
    const inView =
      p.visible &&
      p.x > -margin &&
      p.x < cam.width + margin &&
      p.y > -margin &&
      p.y < cam.height + margin;
    const matched = !matching || matching.has(card.id);
    const dimmed = Boolean(selectedTownId) && card.townId !== selectedTownId;
    const playing =
      card.kind === "tab"
        ? card.tab.media?.playbackState === "playing"
        : playingTrackKey === `${card.playlist.id}:${card.item.id}`;
    return { card, p, scale, inView, matched, dimmed, playing };
  });

  // Sort priority: focused card & selected-town cards first, then playing, then nearest depth.
  rawProjected.sort((a, b) => {
    const aPrio = (a.card.id === focusedCardId ? 0 : a.dimmed ? 2 : 1) * 100000 + (a.playing ? -2000 : 0) + a.p.depth;
    const bPrio = (b.card.id === focusedCardId ? 0 : b.dimmed ? 2 : 1) * 100000 + (b.playing ? -2000 : 0) + b.p.depth;
    return aPrio - bPrio;
  });

  let domCount = 0;
  const results: ProjectedCard[] = rawProjected.map((item) => {
    const canBeFull =
      item.inView &&
      item.scale >= FULL_CARD_MIN_SCALE &&
      item.p.scale < FULL_CARD_MAX_SCALE &&
      domCount < MAX_DOM_CARDS;
    if (canBeFull) domCount++;
    return {
      ...item,
      full: canBeFull,
      far: canBeFull && item.scale < FAR_CARD_SCALE,
    };
  });

  // Draw ground holo-pedestals, light tethers, sonar waves, and ultra-far mini cards back-to-front.
  const paintOrder = [...results].sort((a, b) => b.p.depth - a.p.depth);
  for (const item of paintOrder) {
    if (!item.inView) continue;
    const { card, p, scale, full, matched, dimmed, playing } = item;
    const ground = cam.project({ x: card.x, y: 4, z: card.z });
    if (!ground.visible) continue;

    const baseAlpha = dimmed ? 0.52 : matched ? 1 : 0.28;
    const isLifting = liftingCardId === card.id;
    const accentColor = isLifting
      ? colors.accent
      : playing
        ? colors.playing
        : `hsl(${card.hue}, 74%, ${colors.dark ? 62 : 48}%)`;

    // Glowing vertical energy tether from ground pedestal to floating card base.
    const cardBottomY = p.y + (CARD_HEIGHT * scale) / 2;
    if (ground.y > cardBottomY - 6) {
      const grad = ctx.createLinearGradient(p.x, cardBottomY, ground.x, ground.y);
      grad.addColorStop(
        0,
        isLifting
          ? colors.accent
          : playing
            ? `rgba(239, 68, 68, ${(0.55 * baseAlpha).toFixed(3)})`
            : `hsla(${card.hue}, 72%, 60%, ${(0.5 * baseAlpha).toFixed(3)})`,
      );
      grad.addColorStop(
        1,
        isLifting
          ? `rgba(167, 139, 250, 0.35)`
          : playing
            ? `rgba(239, 68, 68, ${(0.1 * baseAlpha).toFixed(3)})`
            : `hsla(${card.hue}, 72%, 60%, ${(0.1 * baseAlpha).toFixed(3)})`,
      );
      ctx.strokeStyle = grad;
      ctx.lineWidth = isLifting ? Math.max(2.5, 3.6 * scale) : Math.max(1, Math.min(2.6, 2.2 * scale));
      ctx.beginPath();
      ctx.moveTo(p.x, cardBottomY);
      ctx.lineTo(ground.x, ground.y);
      ctx.stroke();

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

    // Holo-pedestal disc on the platform floor.
    const padRx = Math.max(4, 24 * p.scale);
    const padRy = Math.max(2, 11 * p.scale);
    ctx.save();
    ctx.globalAlpha = 0.52 * baseAlpha;
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.ellipse(ground.x, ground.y, padRx, padRy, 0, 0, Math.PI * 2);
    ctx.fill();

    // Crisp outer pedestal ring.
    ctx.globalAlpha = 0.78 * baseAlpha;
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = Math.max(1, 1.5 * scale);
    ctx.beginPath();
    ctx.ellipse(ground.x, ground.y, padRx * 1.45, padRy * 1.45, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Expanding audio sonar ripples under actively playing cards!
    if (playing && !dimmed && !reducedMotion) {
      for (let wave = 0; wave < 2; wave++) {
        const t = (timeSec * 0.75 + wave * 0.5) % 1;
        const rMult = 1.4 + t * 3.8;
        ctx.globalAlpha = (1 - t) * 0.65;
        ctx.strokeStyle = colors.playing;
        ctx.lineWidth = Math.max(1.2, 2.2 * scale);
        ctx.beginPath();
        ctx.ellipse(ground.x, ground.y, padRx * rMult, padRy * rMult, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Ultra-far mini holographic card fallback (only below scale 0.085).
    if (!full) {
      drawMiniHoloCard(ctx, p.x, p.y, scale, card.hue, playing, 0.92 * baseAlpha, colors);
    }

    // Target reticle on the focused card.
    if (card.id === focusedCardId && full) {
      drawTargetReticle(ctx, p.x, p.y, CARD_WIDTH * scale, CARD_HEIGHT * scale, card.hue, timeSec, reducedMotion);
    }
  }

  // 6) Crisp 3D orbit pivot crosshair when rotating / tilting via the gimbal widget or right-drag.
  if (showPivot) {
    const pivot = cam.project({ x: cam.current.x, y: cam.current.y, z: cam.current.z });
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

  return results;
}
