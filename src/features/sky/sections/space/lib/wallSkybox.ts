import type { SpaceCamera } from "./camera";
import type { Bounds, Point } from "./layout";
import type { SpaceWallFit, SpaceWallShape, WallTextureAsset } from "../hooks/useSpaceWallpapers";

/**
 * Exact Y coordinate of the Space tactical grid floor (`-ISLAND_THICKNESS - 2` in `renderer.ts`).
 * Walls and 360° sky domes render strictly ABOVE the floor edge (`y >= SPACE_FLOOR_Y`),
 * leaving the floor itself completely untouched (`alpha = 0`).
 */
export const SPACE_FLOOR_Y = -50;

/** Wall height relative to room half-extent/radius (tall enough to cover upward floor-level gaze cleanly). */
export const WALL_HEIGHT_RATIO = 1.45;

export type SpaceRoomBounds = {
  shape: SpaceWallShape;
  cx: number;
  cz: number;
  radius: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  floorY: number;
  topY: number;
  width: number;
  height: number;
  wallAspect: number;
};

export type SpaceWallFace = "north" | "east" | "south" | "west";

export type SpaceWallHit = {
  face: SpaceWallFace;
  wallIndex: 0 | 1 | 2 | 3;
  t: number;
  point: Point;
  u: number;
  v: number;
};

export type SpaceDomeHit = {
  u: number;
  v: number;
  elev: number;
};

export type MappedWallUv = {
  u: number;
  v: number;
  visible: boolean;
};

const SHAPE_TO_INT: Record<SpaceWallShape, number> = {
  box: 0,
  cylinder: 1,
  dome: 2,
};

const FIT_MODE_TO_INT: Record<SpaceWallFit, number> = {
  bottom: 0,
  center: 1,
  top: 2,
  repeat: 3,
  mirror: 4,
  fit: 5,
  stretch: 6,
};

const WALL_FACES: readonly SpaceWallFace[] = ["north", "east", "south", "west"];

/**
 * Compute the 3D world-space bounding perimeter enclosing the Space floor.
 * - For `box`: square room anchored to `worldBounds`, expanding only if the camera moves far out.
 * - For `cylinder` and `dome`: circular perimeter whose radius encloses all corners of `worldBounds`
 *   and the camera so the camera never clips outside the floor edge.
 */
export function computeSpaceRoomBounds(
  worldBounds: Bounds,
  camPos: Point,
  camDistance: number,
  shape: SpaceWallShape = "box",
): SpaceRoomBounds {
  const cx = (worldBounds.minX + worldBounds.maxX) * 0.5;
  const cz = (worldBounds.minZ + worldBounds.maxZ) * 0.5;
  const hw = (worldBounds.maxX - worldBounds.minX) * 0.5;
  const hd = (worldBounds.maxZ - worldBounds.minZ) * 0.5;

  const basePad = Math.max(480, Math.max(hw, hd) * 0.25);

  if (shape === "box") {
    const baseHalf = Math.max(hw, hd, 900) + basePad;
    const camHalf = Math.max(Math.abs(camPos.x - cx), Math.abs(camPos.z - cz)) + Math.max(320, camDistance * 0.08);
    const half = Math.max(baseHalf, camHalf);
    const width = half * 2;
    const height = half * WALL_HEIGHT_RATIO;
    return {
      shape,
      cx,
      cz,
      radius: half,
      minX: cx - half,
      maxX: cx + half,
      minZ: cz - half,
      maxZ: cz + half,
      floorY: SPACE_FLOOR_Y,
      topY: SPACE_FLOOR_Y + height,
      width,
      height,
      wallAspect: width / height,
    };
  }

  const baseRadius = Math.max(Math.hypot(hw, hd), 900) + basePad;
  const camRadius = Math.hypot(camPos.x - cx, camPos.z - cz) + Math.max(320, camDistance * 0.08);
  const radius = Math.max(baseRadius, camRadius);
  const width = radius * 2;
  const height = radius * WALL_HEIGHT_RATIO;
  const arcWidth = Math.PI * 0.5 * radius;
  return {
    shape,
    cx,
    cz,
    radius,
    minX: cx - radius,
    maxX: cx + radius,
    minZ: cz - radius,
    maxZ: cz + radius,
    floorY: SPACE_FLOOR_Y,
    topY: SPACE_FLOOR_Y + height,
    width,
    height,
    wallAspect: arcWidth / height,
  };
}

/**
 * Analytical CPU mirror of the fragment shader's ray-vs-4-walls (Box) intersection.
 * Returns `null` whenever a ray hits the floor (`y = floorY`) before a wall,
 * or goes above `topY` / below `floorY` — ensuring walls render ONLY above the floor edge.
 */
export function intersectSpaceWalls(origin: Point, dir: Point, room: SpaceRoomBounds): SpaceWallHit | null {
  const eps = 1e-6;
  const tFloor = dir.y < -eps ? (room.floorY - origin.y) / dir.y : 1e20;
  const tx = dir.x > eps ? (room.maxX - origin.x) / dir.x : dir.x < -eps ? (room.minX - origin.x) / dir.x : 1e20;
  const tz = dir.z > eps ? (room.maxZ - origin.z) / dir.z : dir.z < -eps ? (room.minZ - origin.z) / dir.z : 1e20;

  const tWall = Math.min(tx, tz);
  if (tWall >= 1e19 || tFloor < tWall) return null;

  const point: Point = {
    x: origin.x + dir.x * tWall,
    y: origin.y + dir.y * tWall,
    z: origin.z + dir.z * tWall,
  };
  if (point.y < room.floorY - 1e-4 || point.y > room.topY + 1e-4) return null;

  const v = Math.max(0, Math.min(1, (room.topY - point.y) / room.height));

  if (tz <= tx) {
    if (dir.z < 0) {
      return {
        face: "north",
        wallIndex: 0,
        t: tWall,
        point,
        u: (point.x - room.minX) / room.width,
        v,
      };
    }
    return {
      face: "south",
      wallIndex: 2,
      t: tWall,
      point,
      u: (room.maxX - point.x) / room.width,
      v,
    };
  }
  if (dir.x > 0) {
    return {
      face: "east",
      wallIndex: 1,
      t: tWall,
      point,
      u: (point.z - room.minZ) / room.width,
      v,
    };
  }
  return {
    face: "west",
    wallIndex: 3,
    t: tWall,
    point,
    u: (room.maxZ - point.z) / room.width,
    v,
  };
}

/**
 * Analytical CPU mirror of the fragment shader's ray-vs-360°-Cylinder intersection.
 * Wraps the 4 PilPod wallpapers around 90° arcs rising from the circular floor rim,
 * returning `null` whenever a ray hits the circular floor before the curved wall.
 */
export function intersectSpaceCylinder(origin: Point, dir: Point, room: SpaceRoomBounds): SpaceWallHit | null {
  const eps = 1e-6;
  const tFloor = dir.y < -eps ? (room.floorY - origin.y) / dir.y : 1e20;
  const ocX = origin.x - room.cx;
  const ocZ = origin.z - room.cz;
  const a = dir.x * dir.x + dir.z * dir.z;
  if (a < 1e-10) return null;

  const b = ocX * dir.x + ocZ * dir.z;
  const c = ocX * ocX + ocZ * ocZ - room.radius * room.radius;
  const disc = b * b - a * c;
  if (disc < 0) return null;

  const tCyl = (-b + Math.sqrt(disc)) / a;
  if (tCyl <= 0 || tFloor < tCyl) return null;

  const point: Point = {
    x: origin.x + dir.x * tCyl,
    y: origin.y + dir.y * tCyl,
    z: origin.z + dir.z * tCyl,
  };
  if (point.y < room.floorY - 1e-4 || point.y > room.topY + 1e-4) return null;

  const relX = point.x - room.cx;
  const relZ = point.z - room.cz;
  const twoPi = Math.PI * 2;
  const angle = Math.atan2(relX, -relZ);
  const shifted = (((angle + Math.PI * 0.25) % twoPi) + twoPi) % twoPi;
  const quad = shifted / (Math.PI * 0.5);
  const wallIndex = Math.min(3, Math.floor(quad)) as 0 | 1 | 2 | 3;
  const u = Math.max(0, Math.min(1, quad - wallIndex));
  const v = Math.max(0, Math.min(1, (room.topY - point.y) / room.height));

  return {
    face: WALL_FACES[wallIndex],
    wallIndex,
    t: tCyl,
    point,
    u,
    v,
  };
}

/**
 * Analytical CPU mirror of the fragment shader's 360° Equirectangular Sky Dome projection.
 * Returns `null` whenever a ray hits the circular Space floor disc (`y = floorY`, `r < room.radius`)
 * so the floor stays 100% transparent and untouched; returns continuous `(u, v)` everywhere above
 * the circular floor edge (all the way to the zenith, zero corners / zero top cutoff).
 */
export function sampleSpaceDome(
  origin: Point,
  dir: Point,
  room: SpaceRoomBounds,
  yawOffsetRad = 0,
  horizonOffsetRad = 0,
): SpaceDomeHit | null {
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (len < 1e-9) return null;
  const rx = dir.x / len;
  const ry = dir.y / len;
  const rz = dir.z / len;

  if (ry < -1e-5) {
    const tFloor = (room.floorY - origin.y) / ry;
    if (tFloor > 0) {
      const fx = origin.x + rx * tFloor - room.cx;
      const fz = origin.z + rz * tFloor - room.cz;
      if (fx * fx + fz * fz < room.radius * room.radius) {
        return null;
      }
    }
  } else if (origin.y <= room.floorY && ry <= 0) {
    return null;
  }

  const cY = Math.cos(yawOffsetRad);
  const sY = Math.sin(yawOffsetRad);
  const dx = rx * cY - rz * sY;
  const dy = ry;
  const dz = rx * sY + rz * cY;

  const hLen = Math.hypot(dx, dz);
  const hx = hLen > 1e-6 ? dx : 0;
  const hz = hLen > 1e-6 ? dz : -1;
  const u = (((Math.atan2(hx, -hz) / (Math.PI * 2) + 0.5) % 1) + 1) % 1;
  const halfPi = Math.PI * 0.5;
  const elev = Math.max(-halfPi, Math.min(halfPi, Math.asin(Math.max(-1, Math.min(1, dy))) + horizonOffsetRad));
  const v = Math.max(0, Math.min(1, 0.5 - elev / Math.PI));
  return { u, v, elev };
}

/**
 * Analytical CPU mirror of the shader's wall-to-image UV mapping for all fit options.
 * `v = 0` is the top of the wall/image; `v = 1` is the bottom / floor edge.
 */
export function mapWallUv(
  uRaw: number,
  vRaw: number,
  wallAspect: number,
  imgAspect: number,
  fit: SpaceWallFit,
): MappedWallUv {
  const safeWall = Math.max(0.05, wallAspect);
  const safeImg = Math.max(0.05, imgAspect);

  switch (fit) {
    case "bottom": {
      if (safeWall > safeImg) {
        const scaleV = safeImg / safeWall;
        return { u: uRaw, v: 1 - (1 - vRaw) * scaleV, visible: true };
      }
      const scaleU = safeWall / safeImg;
      return { u: 0.5 + (uRaw - 0.5) * scaleU, v: vRaw, visible: true };
    }
    case "center": {
      if (safeWall > safeImg) {
        const scaleV = safeImg / safeWall;
        return { u: uRaw, v: 0.5 + (vRaw - 0.5) * scaleV, visible: true };
      }
      const scaleU = safeWall / safeImg;
      return { u: 0.5 + (uRaw - 0.5) * scaleU, v: vRaw, visible: true };
    }
    case "top": {
      if (safeWall > safeImg) {
        const scaleV = safeImg / safeWall;
        return { u: uRaw, v: vRaw * scaleV, visible: true };
      }
      const scaleU = safeWall / safeImg;
      return { u: 0.5 + (uRaw - 0.5) * scaleU, v: vRaw, visible: true };
    }
    case "repeat": {
      const tiles = Math.max(1, safeWall / safeImg);
      const u = (((uRaw * tiles) % 1) + 1) % 1;
      return { u, v: vRaw, visible: true };
    }
    case "mirror": {
      const tiles = Math.max(1, safeWall / safeImg);
      const t = (((uRaw * tiles) % 2) + 2) % 2;
      return { u: t <= 1 ? t : 2 - t, v: vRaw, visible: true };
    }
    case "fit": {
      if (safeWall > safeImg) {
        const fracU = safeImg / safeWall;
        const u = (uRaw - 0.5) / fracU + 0.5;
        return { u, v: vRaw, visible: u >= 0 && u <= 1 };
      }
      const fracV = safeWall / safeImg;
      const v = 1 - (1 - vRaw) / fracV;
      return { u: uRaw, v, visible: v >= 0 && v <= 1 };
    }
    case "stretch":
      return { u: uRaw, v: vRaw, visible: true };
  }
}

export const SKYBOX_VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const SKYBOX_FRAGMENT_SHADER = `
precision highp float;

const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;
const float HALF_PI = 1.57079632679;

varying vec2 vUv;

uniform vec2 uResolution;
uniform float uFocal;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uCamPos;

uniform vec2 uRoomMin;
uniform vec2 uRoomMax;
uniform vec2 uCenter;
uniform float uRadius;
uniform float uFloorY;
uniform float uTopY;

uniform sampler2D uWall0;
uniform sampler2D uWall1;
uniform sampler2D uWall2;
uniform sampler2D uWall3;
uniform sampler2D uDome;
uniform vec4 uImgAspects;

uniform int uWallShape;
uniform int uFitMode;
uniform float uDomeYaw;
uniform float uDomeHorizon;
uniform float uDark;
uniform vec3 uAccent;

vec3 sampleWall(int idx, vec2 uv) {
  if (idx == 0) return texture2D(uWall0, uv).rgb;
  if (idx == 1) return texture2D(uWall1, uv).rgb;
  if (idx == 2) return texture2D(uWall2, uv).rgb;
  return texture2D(uWall3, uv).rgb;
}

float wallImgAspect(int idx) {
  if (idx == 0) return uImgAspects.x;
  if (idx == 1) return uImgAspects.y;
  if (idx == 2) return uImgAspects.z;
  return uImgAspects.w;
}

vec3 gradeWall(vec3 col, float isDark) {
  if (isDark > 0.5) {
    return clamp(col * 0.88 + vec3(0.01, 0.014, 0.028), 0.0, 1.0);
  }
  return clamp(mix(col, vec3(0.95, 0.96, 0.99), 0.18), 0.0, 1.0);
}

vec3 gradeDome(vec3 col, float isDark) {
  if (isDark > 0.5) {
    return clamp(col * 0.95, 0.0, 1.0);
  }
  return clamp(mix(col, vec3(0.96, 0.97, 1.0), 0.08), 0.0, 1.0);
}

void main() {
  vec2 screenOffset = (vUv - 0.5) * uResolution;
  vec3 rd = normalize(uForward * uFocal + uRight * screenOffset.x + uUp * screenOffset.y);
  vec3 ro = uCamPos;

  // ── Mode 2: 360° Equirectangular Sky Dome ──────────────────────────────────
  if (uWallShape == 2) {
    // Keep the circular Space floor disc 100% transparent so the floor & grid stay untouched.
    if (rd.y < -1e-5) {
      float tFloor = (uFloorY - ro.y) / rd.y;
      if (tFloor > 0.0) {
        vec2 floorDelta = (ro.xz + rd.xz * tFloor) - uCenter;
        if (dot(floorDelta, floorDelta) < uRadius * uRadius) {
          gl_FragColor = vec4(0.0);
          return;
        }
      }
    }

    float cY = cos(uDomeYaw);
    float sY = sin(uDomeYaw);
    vec3 d = vec3(rd.x * cY - rd.z * sY, rd.y, rd.x * sY + rd.z * cY);

    // Guard against atan(0, 0) at exact zenith/nadir, and compute dual continuous
    // longitudes (uA seamless across North, uB seamless across South) so hardware
    // LINEAR_MIPMAP_LINEAR + anisotropic filtering never triggers a 1px seam artifact.
    vec2 hz = length(d.xz) > 1e-6 ? d.xz : vec2(0.0, -1.0);
    float uA = atan(hz.x, -hz.y) / TWO_PI + 0.5;
    float uB = atan(-hz.x, hz.y) / TWO_PI;
    float elev = clamp(asin(clamp(d.y, -1.0, 1.0)) + uDomeHorizon, -HALF_PI, HALF_PI);
    float v = clamp(0.5 - elev / PI, 0.0005, 0.9995);

    vec3 colA = texture2D(uDome, vec2(uA, v)).rgb;
    vec3 colB = texture2D(uDome, vec2(uB, v)).rgb;
    vec3 color = gradeDome(hz.y < 0.0 ? colA : colB, uDark);

    gl_FragColor = vec4(color, 1.0);
    return;
  }

  // ── Modes 0 (4 Walls Box) & 1 (360° Curved Cylinder) ───────────────────────
  float wallH = max(1.0, uTopY - uFloorY);
  float wallAspect = 1.0;
  int wallIdx = 0;
  float uRaw = 0.0;
  float vRaw = 0.0;

  if (uWallShape == 1) {
    float tFloor = rd.y < -1e-5 ? (uFloorY - ro.y) / rd.y : 1e9;
    vec2 oc = ro.xz - uCenter;
    float a = dot(rd.xz, rd.xz);
    if (a < 1e-7) {
      gl_FragColor = vec4(0.0);
      return;
    }
    float b = dot(oc, rd.xz);
    float c = dot(oc, oc) - uRadius * uRadius;
    float disc = b * b - a * c;
    if (disc < 0.0) {
      gl_FragColor = vec4(0.0);
      return;
    }
    float tCyl = (-b + sqrt(disc)) / a;
    if (tCyl <= 0.0 || tFloor < tCyl) {
      gl_FragColor = vec4(0.0);
      return;
    }
    vec3 p = ro + rd * tCyl;
    if (p.y < uFloorY || p.y > uTopY) {
      gl_FragColor = vec4(0.0);
      return;
    }
    vec2 rel = p.xz - uCenter;
    vec2 hz = length(rel) > 1e-6 ? rel : vec2(0.0, -1.0);
    float angle = atan(hz.x, -hz.y);
    float shifted = mod(angle + PI * 0.25 + TWO_PI, TWO_PI);
    float quad = shifted / HALF_PI;
    float fIdx = min(3.0, floor(quad));
    wallIdx = int(fIdx);
    uRaw = clamp(quad - fIdx, 0.0, 1.0);
    vRaw = clamp((uTopY - p.y) / wallH, 0.0, 1.0);
    wallAspect = (HALF_PI * uRadius) / wallH;
  } else {
    // Floor plane hit — anything that hits the floor before a wall stays 100% transparent.
    // Note: uRoomMin and uRoomMax are vec2(x, z), so Z is component .y.
    float tFloor = rd.y < -1e-5 ? (uFloorY - ro.y) / rd.y : 1e9;
    float tx = rd.x > 1e-5 ? (uRoomMax.x - ro.x) / rd.x : (rd.x < -1e-5 ? (uRoomMin.x - ro.x) / rd.x : 1e9);
    float tz = rd.z > 1e-5 ? (uRoomMax.y - ro.z) / rd.z : (rd.z < -1e-5 ? (uRoomMin.y - ro.z) / rd.z : 1e9);
    float tWall = min(tx, tz);

    if (tWall >= 1e8 || tFloor < tWall) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec3 p = ro + rd * tWall;
    if (p.y < uFloorY || p.y > uTopY) {
      gl_FragColor = vec4(0.0);
      return;
    }

    float wallW = max(1.0, uRoomMax.x - uRoomMin.x);
    wallAspect = wallW / wallH;

    if (tz <= tx) {
      if (rd.z < 0.0) {
        wallIdx = 0;
        uRaw = (p.x - uRoomMin.x) / wallW;
      } else {
        wallIdx = 2;
        uRaw = (uRoomMax.x - p.x) / wallW;
      }
    } else {
      if (rd.x > 0.0) {
        wallIdx = 1;
        uRaw = (p.z - uRoomMin.y) / wallW;
      } else {
        wallIdx = 3;
        uRaw = (uRoomMax.y - p.z) / wallW;
      }
    }

    // vRaw = 0 at wall top, vRaw = 1 right at the floor edge (y = uFloorY).
    vRaw = clamp((uTopY - p.y) / wallH, 0.0, 1.0);
  }

  float imgAspect = max(0.05, wallImgAspect(wallIdx));

  vec2 uv = vec2(uRaw, vRaw);
  bool clampU = true;

  if (uFitMode == 0) {
    // Bottom (cover anchored to floor edge)
    if (wallAspect > imgAspect) {
      float scaleV = imgAspect / wallAspect;
      uv = vec2(uRaw, 1.0 - (1.0 - vRaw) * scaleV);
    } else {
      float scaleU = wallAspect / imgAspect;
      uv = vec2(0.5 + (uRaw - 0.5) * scaleU, vRaw);
    }
  } else if (uFitMode == 1) {
    // Center (cover centered)
    if (wallAspect > imgAspect) {
      float scaleV = imgAspect / wallAspect;
      uv = vec2(uRaw, 0.5 + (vRaw - 0.5) * scaleV);
    } else {
      float scaleU = wallAspect / imgAspect;
      uv = vec2(0.5 + (uRaw - 0.5) * scaleU, vRaw);
    }
  } else if (uFitMode == 2) {
    // Top (cover anchored to top)
    if (wallAspect > imgAspect) {
      float scaleV = imgAspect / wallAspect;
      uv = vec2(uRaw, vRaw * scaleV);
    } else {
      float scaleU = wallAspect / imgAspect;
      uv = vec2(0.5 + (uRaw - 0.5) * scaleU, vRaw);
    }
  } else if (uFitMode == 3) {
    // Repeat horizontally using hardware REPEAT with full image height
    float tiles = max(1.0, wallAspect / imgAspect);
    uv = vec2(uRaw * tiles, vRaw);
    clampU = false;
  } else if (uFitMode == 4) {
    // Seamless mirrored horizontal repeat
    float tiles = max(1.0, wallAspect / imgAspect);
    float t = mod(uRaw * tiles, 2.0);
    uv = vec2(t <= 1.0 ? t : 2.0 - t, vRaw);
  } else if (uFitMode == 5) {
    // Fit (entire uncropped image resting on the floor edge)
    if (wallAspect > imgAspect) {
      float fracU = imgAspect / wallAspect;
      float uFit = (uRaw - 0.5) / fracU + 0.5;
      if (uFit < 0.0 || uFit > 1.0) {
        gl_FragColor = vec4(0.0);
        return;
      }
      uv = vec2(uFit, vRaw);
    } else {
      float fracV = wallAspect / imgAspect;
      float vFit = 1.0 - (1.0 - vRaw) / fracV;
      if (vFit < 0.0 || vFit > 1.0) {
        gl_FragColor = vec4(0.0);
        return;
      }
      uv = vec2(uRaw, vFit);
    }
  }
  // uFitMode == 6 is Stretch (uv = vec2(uRaw, vRaw))

  vec2 sampleUv = vec2(
    clampU ? clamp(uv.x, 0.001, 0.999) : uv.x,
    clamp(uv.y, 0.001, 0.999)
  );
  vec3 color = gradeWall(sampleWall(wallIdx, sampleUv), uDark);

  vec3 pillarCol = uDark > 0.5 ? vec3(0.05, 0.07, 0.13) : vec3(0.84, 0.88, 0.94);
  float cornerDist = min(uRaw, 1.0 - uRaw);
  if (uWallShape == 0) {
    // Subtle corner shading + slim pillar crease separating the 4 flat walls.
    float cornerAo = mix(uDark > 0.5 ? 0.72 : 0.88, 1.0, smoothstep(0.0, 0.045, cornerDist));
    color *= cornerAo;
    float pillar = 1.0 - smoothstep(0.002, 0.006, cornerDist);
    color = mix(color, pillarCol, pillar * 0.78);
  } else {
    // Clean slim arc divider between the 4 curved cylinder panels without sharp corner shadow.
    float seam = 1.0 - smoothstep(0.0015, 0.0045, cornerDist);
    color = mix(color, pillarCol, seam * 0.55);
  }

  // Crisp subtle floor-edge seam right where the wall meets the floor (y = uFloorY).
  float floorEdge = smoothstep(0.993, 1.0, vRaw);
  color = mix(color, mix(pillarCol, uAccent, 0.45), floorEdge * (uDark > 0.5 ? 0.55 : 0.35));

  gl_FragColor = vec4(color, 1.0);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error("[space-skybox] shader compile failed:", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, SKYBOX_VERTEX_SHADER);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, SKYBOX_FRAGMENT_SHADER);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error("[space-skybox] program link failed:", gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function createFallbackTexture(gl: WebGLRenderingContext): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex;
}

function parseHexOrRgb(color: string): [number, number, number] {
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255];
      }
    }
  }
  const m = trimmed.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (m) {
    return [Math.min(1, Number(m[1]) / 255), Math.min(1, Number(m[2]) / 255), Math.min(1, Number(m[3]) / 255)];
  }
  return [0.545, 0.361, 0.965];
}

type Uniforms = {
  uResolution: WebGLUniformLocation | null;
  uFocal: WebGLUniformLocation | null;
  uForward: WebGLUniformLocation | null;
  uRight: WebGLUniformLocation | null;
  uUp: WebGLUniformLocation | null;
  uCamPos: WebGLUniformLocation | null;
  uRoomMin: WebGLUniformLocation | null;
  uRoomMax: WebGLUniformLocation | null;
  uCenter: WebGLUniformLocation | null;
  uRadius: WebGLUniformLocation | null;
  uFloorY: WebGLUniformLocation | null;
  uTopY: WebGLUniformLocation | null;
  uWall0: WebGLUniformLocation | null;
  uWall1: WebGLUniformLocation | null;
  uWall2: WebGLUniformLocation | null;
  uWall3: WebGLUniformLocation | null;
  uDome: WebGLUniformLocation | null;
  uImgAspects: WebGLUniformLocation | null;
  uWallShape: WebGLUniformLocation | null;
  uFitMode: WebGLUniformLocation | null;
  uDomeYaw: WebGLUniformLocation | null;
  uDomeHorizon: WebGLUniformLocation | null;
  uDark: WebGLUniformLocation | null;
  uAccent: WebGLUniformLocation | null;
};

export type SpaceWallSkyboxConfig = {
  enabled: boolean;
  shape: SpaceWallShape;
  fit: SpaceWallFit;
  walls: readonly [WallTextureAsset, WallTextureAsset, WallTextureAsset, WallTextureAsset] | null;
  dome: WallTextureAsset | null;
  domeYawDeg?: number;
  domeHorizonDeg?: number;
};

/**
 * Hardware-accelerated WebGL 1.0 renderer for PilPod Space environments:
 * - `dome`: Seamless 4096×2048 360° equirectangular sky dome above the circular floor edge.
 * - `cylinder`: Smooth curved 360° panoramic wall wrapping 4 PilPod wallpapers around a circular floor.
 * - `box`: 4-wall square room wrapping PilPod wallpapers.
 *
 * All modes leave the Space floor area (`y = SPACE_FLOOR_Y`) 100% transparent (`alpha = 0`).
 * Strictly evicts old 4096×2048 dome textures from GPU VRAM to keep usage low (~44 MB).
 *
 * Survives a lost WebGL context (GPU reset, driver update, too many contexts): it
 * stops drawing when the context is lost, and when the browser restores it, rebuilds
 * the program and buffers and uploads the current wall or dome images again
 * (SPACE-34). `onRestored` lets the owner draw a frame right away.
 */
export class SpaceWallSkybox {
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private quadBuffer: WebGLBuffer | null = null;
  private fallbackTexture: WebGLTexture | null = null;
  private uniforms: Uniforms | null = null;
  private anisoExt: EXT_texture_filter_anisotropic | null = null;
  private maxAniso = 1;

  private textures = new Map<string, WebGLTexture>();
  private domeTextures = new Map<string, WebGLTexture>();
  private activeKeys: [string, string, string, string] | null = null;
  private activeAspects: [number, number, number, number] = [1, 1, 1, 1];
  private activeDomeKey: string | null = null;
  private enabled = false;
  private shape: SpaceWallShape = "dome";
  private fit: SpaceWallFit = "center";
  private domeYawRad = 0;
  private domeHorizonRad = 0;
  /** The last configuration, uploaded again after a context restore. */
  private config: SpaceWallSkyboxConfig | null = null;
  private lost = false;
  /** Signature of the last rendered WebGL frame; unchanged frames skip drawArrays (SPACE-105). */
  private lastDrawKey: string | null = null;
  private lastRoom: SpaceRoomBounds | null = null;
  private readonly removeListeners: () => void = () => {};

  constructor(
    canvas: HTMLCanvasElement,
    private readonly onRestored?: () => void,
  ) {
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) return;

    const setLostClass = (isLost: boolean) => {
      canvas.classList?.toggle("is-lost", isLost);
    };
    const lost = (event: Event) => {
      // Tells the browser we will handle the restore; without it there is none.
      event.preventDefault();
      this.lost = true;
      setLostClass(true);
      this.dropGpuObjects();
    };
    const restored = () => {
      this.lost = false;
      setLostClass(false);
      this.init(gl);
      if (this.config) this.setConfig(this.config);
      this.onRestored?.();
    };
    canvas.addEventListener?.("webglcontextlost", lost);
    canvas.addEventListener?.("webglcontextrestored", restored);
    this.removeListeners = () => {
      canvas.removeEventListener?.("webglcontextlost", lost);
      canvas.removeEventListener?.("webglcontextrestored", restored);
    };
    if (gl.isContextLost?.()) {
      this.lost = true;
      setLostClass(true);
      return;
    }
    setLostClass(false);
    this.init(gl);
  }

  /** Build the program, quad buffer, fallback texture and uniforms on a (new or restored) context. */
  private init(gl: WebGLRenderingContext): void {
    const program = createProgram(gl);
    if (!program) return;

    const quadBuffer = gl.createBuffer();
    if (!quadBuffer) {
      gl.deleteProgram(program);
      return;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(program, "aPos");
    gl.useProgram(program);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const anisoExt =
      gl.getExtension("EXT_texture_filter_anisotropic") || gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
    if (anisoExt) {
      this.anisoExt = anisoExt;
      this.maxAniso = Math.min(8, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1);
    }

    this.fallbackTexture = createFallbackTexture(gl);
    this.gl = gl;
    this.program = program;
    this.quadBuffer = quadBuffer;
    this.uniforms = {
      uResolution: gl.getUniformLocation(program, "uResolution"),
      uFocal: gl.getUniformLocation(program, "uFocal"),
      uForward: gl.getUniformLocation(program, "uForward"),
      uRight: gl.getUniformLocation(program, "uRight"),
      uUp: gl.getUniformLocation(program, "uUp"),
      uCamPos: gl.getUniformLocation(program, "uCamPos"),
      uRoomMin: gl.getUniformLocation(program, "uRoomMin"),
      uRoomMax: gl.getUniformLocation(program, "uRoomMax"),
      uCenter: gl.getUniformLocation(program, "uCenter"),
      uRadius: gl.getUniformLocation(program, "uRadius"),
      uFloorY: gl.getUniformLocation(program, "uFloorY"),
      uTopY: gl.getUniformLocation(program, "uTopY"),
      uWall0: gl.getUniformLocation(program, "uWall0"),
      uWall1: gl.getUniformLocation(program, "uWall1"),
      uWall2: gl.getUniformLocation(program, "uWall2"),
      uWall3: gl.getUniformLocation(program, "uWall3"),
      uDome: gl.getUniformLocation(program, "uDome"),
      uImgAspects: gl.getUniformLocation(program, "uImgAspects"),
      uWallShape: gl.getUniformLocation(program, "uWallShape"),
      uFitMode: gl.getUniformLocation(program, "uFitMode"),
      uDomeYaw: gl.getUniformLocation(program, "uDomeYaw"),
      uDomeHorizon: gl.getUniformLocation(program, "uDomeHorizon"),
      uDark: gl.getUniformLocation(program, "uDark"),
      uAccent: gl.getUniformLocation(program, "uAccent"),
    };

    gl.uniform1i(this.uniforms.uWall0, 0);
    gl.uniform1i(this.uniforms.uWall1, 1);
    gl.uniform1i(this.uniforms.uWall2, 2);
    gl.uniform1i(this.uniforms.uWall3, 3);
    gl.uniform1i(this.uniforms.uDome, 4);
    gl.clearColor(0, 0, 0, 0);
  }

  get available(): boolean {
    return !this.lost && this.gl !== null && this.program !== null;
  }

  /** Force the next `render` to redraw (called when the backing canvas is resized/cleared). */
  invalidate(): void {
    this.lastDrawKey = null;
    this.lastRoom = null;
  }

  /** Forget every GPU handle: after a context loss they are all invalid. */
  private dropGpuObjects(): void {
    this.invalidate();
    this.textures.clear();
    this.domeTextures.clear();
    this.program = null;
    this.quadBuffer = null;
    this.fallbackTexture = null;
    this.uniforms = null;
    this.anisoExt = null;
    this.maxAniso = 1;
  }

  get hasWalls(): boolean {
    if (!this.available || !this.enabled) return false;
    return this.shape === "dome" ? this.activeDomeKey !== null : this.activeKeys !== null;
  }

  private uploadTexture(asset: WallTextureAsset, targetMap: Map<string, WebGLTexture>): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;
    const existing = targetMap.get(asset.key);
    if (existing) return existing;

    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, asset.canvas);
    // Hardware REPEAT horizontally (for Repeat mode & seamless 360° wrap); clamp vertically to prevent pole bleed.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.anisoExt && this.maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAniso);
    }
    gl.generateMipmap(gl.TEXTURE_2D);

    targetMap.set(asset.key, tex);
    return tex;
  }

  private pruneWallTextures() {
    const gl = this.gl;
    if (!gl || this.textures.size <= 12) return;
    const keep = new Set<string>(this.activeKeys ?? []);
    for (const [key, tex] of this.textures) {
      if (!keep.has(key)) {
        gl.deleteTexture(tex);
        this.textures.delete(key);
      }
    }
  }

  /**
   * Keep at most 1 active 4096×2048 dome texture in GPU VRAM (~44 MB w/ mipmaps),
   * evicting any inactive dome textures immediately so VRAM stays lean.
   */
  private pruneDomeTextures() {
    const gl = this.gl;
    if (!gl) return;
    for (const [key, tex] of this.domeTextures) {
      if (key !== this.activeDomeKey) {
        gl.deleteTexture(tex);
        this.domeTextures.delete(key);
      }
    }
  }

  setConfig(config: SpaceWallSkyboxConfig): void {
    this.config = config;
    this.invalidate();
    if (!this.available) return;
    this.enabled = config.enabled;
    this.shape = config.shape;
    this.fit = config.fit;
    this.domeYawRad = ((config.domeYawDeg ?? 0) * Math.PI) / 180;
    this.domeHorizonRad = ((config.domeHorizonDeg ?? 0) * Math.PI) / 180;

    if (!config.enabled) {
      this.activeKeys = null;
      this.activeDomeKey = null;
      this.pruneDomeTextures();
      this.clear();
      return;
    }

    if (config.shape === "dome") {
      this.activeKeys = null;
      if (!config.dome) {
        this.activeDomeKey = null;
        this.pruneDomeTextures();
        this.clear();
        return;
      }
      this.uploadTexture(config.dome, this.domeTextures);
      this.activeDomeKey = config.dome.key;
      this.pruneDomeTextures();
      return;
    }

    // Box or Cylinder: evict 4096×2048 dome VRAM immediately when leaving dome mode.
    this.activeDomeKey = null;
    this.pruneDomeTextures();

    if (!config.walls) {
      this.activeKeys = null;
      this.clear();
      return;
    }
    for (const wall of config.walls) {
      this.uploadTexture(wall, this.textures);
    }
    this.activeKeys = [config.walls[0].key, config.walls[1].key, config.walls[2].key, config.walls[3].key];
    this.activeAspects = [
      config.walls[0].aspect,
      config.walls[1].aspect,
      config.walls[2].aspect,
      config.walls[3].aspect,
    ];
    this.pruneWallTextures();
  }

  clear(): void {
    this.invalidate();
    const gl = this.gl;
    if (!gl || this.lost) return;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  render(cam: SpaceCamera, bounds: Bounds, dark: boolean, accentColor: string): SpaceRoomBounds | null {
    const gl = this.gl;
    const u = this.uniforms;
    if (!gl || !this.program || !u || !this.hasWalls) {
      this.clear();
      return null;
    }

    const fb = this.fallbackTexture;
    let t0 = fb;
    let t1 = fb;
    let t2 = fb;
    let t3 = fb;
    let tDome = fb;

    if (this.shape === "dome") {
      tDome = this.activeDomeKey ? (this.domeTextures.get(this.activeDomeKey) ?? null) : null;
      if (!tDome) return null;
    } else {
      if (!this.activeKeys) return null;
      t0 = this.textures.get(this.activeKeys[0]) ?? null;
      t1 = this.textures.get(this.activeKeys[1]) ?? t0;
      t2 = this.textures.get(this.activeKeys[2]) ?? t0;
      t3 = this.textures.get(this.activeKeys[3]) ?? t0;
      if (!t0 || !t1 || !t2 || !t3) return null;
    }

    const camPos = cam.position;
    const room = computeSpaceRoomBounds(bounds, camPos, cam.current.distance, this.shape);
    const { f, r, u: up } = cam.basis();
    const texKey = this.shape === "dome" ? (this.activeDomeKey ?? "") : (this.activeKeys?.join(",") ?? "");
    const drawKey =
      `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}|${cam.width}x${cam.height}|${cam.focal}|` +
      `${camPos.x},${camPos.y},${camPos.z}|${f.x},${f.y},${f.z}|${r.x},${r.y},${r.z}|${up.x},${up.y},${up.z}|` +
      `${room.minX},${room.maxX},${room.minZ},${room.maxZ},${room.cx},${room.cz},${room.radius},${room.floorY},${room.topY}|` +
      `${dark ? 1 : 0}|${accentColor}|${this.shape}|${this.fit}|${this.domeYawRad}|${this.domeHorizonRad}|` +
      `${texKey}|${this.activeAspects[0]},${this.activeAspects[1]},${this.activeAspects[2]},${this.activeAspects[3]}`;

    if (drawKey === this.lastDrawKey && this.lastRoom !== null) {
      return this.lastRoom;
    }

    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    const accent = parseHexOrRgb(accentColor);

    gl.uniform2f(u.uResolution, cam.width, cam.height);
    gl.uniform1f(u.uFocal, cam.focal);
    gl.uniform3f(u.uForward, f.x, f.y, f.z);
    gl.uniform3f(u.uRight, r.x, r.y, r.z);
    gl.uniform3f(u.uUp, up.x, up.y, up.z);
    gl.uniform3f(u.uCamPos, camPos.x, camPos.y, camPos.z);

    gl.uniform2f(u.uRoomMin, room.minX, room.minZ);
    gl.uniform2f(u.uRoomMax, room.maxX, room.maxZ);
    gl.uniform2f(u.uCenter, room.cx, room.cz);
    gl.uniform1f(u.uRadius, room.radius);
    gl.uniform1f(u.uFloorY, room.floorY);
    gl.uniform1f(u.uTopY, room.topY);

    gl.uniform4f(
      u.uImgAspects,
      this.activeAspects[0],
      this.activeAspects[1],
      this.activeAspects[2],
      this.activeAspects[3],
    );
    gl.uniform1i(u.uWallShape, SHAPE_TO_INT[this.shape]);
    gl.uniform1i(u.uFitMode, FIT_MODE_TO_INT[this.fit]);
    gl.uniform1f(u.uDomeYaw, this.domeYawRad);
    gl.uniform1f(u.uDomeHorizon, this.domeHorizonRad);
    gl.uniform1f(u.uDark, dark ? 1 : 0);
    gl.uniform3f(u.uAccent, accent[0], accent[1], accent[2]);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, t1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, t2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, t3);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, tDome);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.lastDrawKey = drawKey;
    this.lastRoom = room;
    return room;
  }

  dispose() {
    this.invalidate();
    this.removeListeners();
    const gl = this.gl;
    if (!gl) return;
    if (this.lost) {
      this.dropGpuObjects();
      this.gl = null;
      return;
    }
    for (const tex of this.textures.values()) {
      gl.deleteTexture(tex);
    }
    this.textures.clear();
    for (const tex of this.domeTextures.values()) {
      gl.deleteTexture(tex);
    }
    this.domeTextures.clear();
    if (this.fallbackTexture) gl.deleteTexture(this.fallbackTexture);
    if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
    if (this.program) gl.deleteProgram(this.program);
    // Clear the canvas back to transparent and leave the context intact: calling
    // WEBGL_lose_context.loseContext() permanently bricks this <canvas> element on
    // re-attach (React.StrictMode double-mount or SPA remount), making Chromium paint
    // a solid white lost-WebGL sad-face placeholder over the stage.
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.gl = null;
    this.program = null;
    this.quadBuffer = null;
    this.fallbackTexture = null;
    this.uniforms = null;
  }
}
