import type { SpaceCamera } from "./camera";
import type { Bounds, Point } from "./layout";
import type { SpaceWallFit, WallTextureAsset } from "../hooks/useSpaceWallpapers";

/**
 * Exact Y coordinate of the Space tactical grid floor (`-ISLAND_THICKNESS - 2` in `renderer.ts`).
 * The 4 wallpaper walls rise strictly UPWARD from this floor edge (`y >= SPACE_FLOOR_Y`),
 * leaving the floor itself completely untouched.
 */
export const SPACE_FLOOR_Y = -50;

/** Wall height relative to room half-extent (tall enough to cover upward floor-level gaze cleanly). */
export const WALL_HEIGHT_RATIO = 1.45;

export type SpaceRoomBounds = {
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

export type MappedWallUv = {
  u: number;
  v: number;
  visible: boolean;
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

/**
 * Compute the 3D world-space bounding walls enclosing the Space floor.
 * Anchored to `worldBounds` during normal browsing, expanding cleanly only if
 * the camera zooms far outside the arena so the camera never clips behind a wall.
 */
export function computeSpaceRoomBounds(
  worldBounds: Bounds,
  camPos: Point,
  camDistance: number,
): SpaceRoomBounds {
  const cx = (worldBounds.minX + worldBounds.maxX) * 0.5;
  const cz = (worldBounds.minZ + worldBounds.maxZ) * 0.5;
  const hw = (worldBounds.maxX - worldBounds.minX) * 0.5;
  const hd = (worldBounds.maxZ - worldBounds.minZ) * 0.5;

  const basePad = Math.max(480, Math.max(hw, hd) * 0.25);
  const baseHalf = Math.max(hw, hd, 900) + basePad;
  const camHalf =
    Math.max(Math.abs(camPos.x - cx), Math.abs(camPos.z - cz)) +
    Math.max(320, camDistance * 0.08);
  const half = Math.max(baseHalf, camHalf);

  const width = half * 2;
  const height = half * WALL_HEIGHT_RATIO;
  return {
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

/**
 * Analytical CPU mirror of the fragment shader's ray-vs-walls intersection.
 * Returns `null` whenever a ray hits the floor (`y = floorY`) before a wall,
 * or goes above `topY` / below `floorY` — ensuring walls render ONLY above the floor edge.
 */
export function intersectSpaceWalls(
  origin: Point,
  dir: Point,
  room: SpaceRoomBounds,
): SpaceWallHit | null {
  const eps = 1e-6;
  const tFloor = dir.y < -eps ? (room.floorY - origin.y) / dir.y : 1e20;
  const tx =
    dir.x > eps
      ? (room.maxX - origin.x) / dir.x
      : dir.x < -eps
        ? (room.minX - origin.x) / dir.x
        : 1e20;
  const tz =
    dir.z > eps
      ? (room.maxZ - origin.z) / dir.z
      : dir.z < -eps
        ? (room.minZ - origin.z) / dir.z
        : 1e20;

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
      const u = ((uRaw * tiles) % 1 + 1) % 1;
      return { u, v: vRaw, visible: true };
    }
    case "mirror": {
      const tiles = Math.max(1, safeWall / safeImg);
      const t = ((uRaw * tiles) % 2 + 2) % 2;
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

const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;

varying vec2 vUv;

uniform vec2 uResolution;
uniform float uFocal;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uCamPos;

uniform vec2 uRoomMin;
uniform vec2 uRoomMax;
uniform float uFloorY;
uniform float uTopY;

uniform sampler2D uWall0;
uniform sampler2D uWall1;
uniform sampler2D uWall2;
uniform sampler2D uWall3;
uniform vec4 uImgAspects;

uniform int uFitMode;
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

void main() {
  vec2 screenOffset = (vUv - 0.5) * uResolution;
  vec3 rd = normalize(uForward * uFocal + uRight * screenOffset.x + uUp * screenOffset.y);
  vec3 ro = uCamPos;

  // Floor plane hit — anything that hits the floor before a wall stays 100% transparent!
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
  float wallH = max(1.0, uTopY - uFloorY);
  float wallAspect = wallW / wallH;

  int wallIdx = 0;
  float uRaw = 0.0;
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
  float vRaw = clamp((uTopY - p.y) / wallH, 0.0, 1.0);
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

  // Subtle corner shading + slim pillar crease separating the 4 different wallpapers.
  float cornerDist = min(uRaw, 1.0 - uRaw);
  float cornerAo = mix(uDark > 0.5 ? 0.72 : 0.88, 1.0, smoothstep(0.0, 0.045, cornerDist));
  color *= cornerAo;
  float pillar = 1.0 - smoothstep(0.002, 0.006, cornerDist);
  vec3 pillarCol = uDark > 0.5 ? vec3(0.05, 0.07, 0.13) : vec3(0.84, 0.88, 0.94);
  color = mix(color, pillarCol, pillar * 0.78);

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
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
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
    return [
      Math.min(1, Number(m[1]) / 255),
      Math.min(1, Number(m[2]) / 255),
      Math.min(1, Number(m[3]) / 255),
    ];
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
  uFloorY: WebGLUniformLocation | null;
  uTopY: WebGLUniformLocation | null;
  uWall0: WebGLUniformLocation | null;
  uWall1: WebGLUniformLocation | null;
  uWall2: WebGLUniformLocation | null;
  uWall3: WebGLUniformLocation | null;
  uImgAspects: WebGLUniformLocation | null;
  uFitMode: WebGLUniformLocation | null;
  uDark: WebGLUniformLocation | null;
  uAccent: WebGLUniformLocation | null;
};

/**
 * Hardware-accelerated WebGL 1.0 renderer for the 4 world-space wallpaper walls
 * rising strictly above the Space floor edge (`y >= SPACE_FLOOR_Y`).
 * Leaves the floor area 100% transparent so the existing Space floor stays untouched.
 */
export class SpaceWallSkybox {
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private quadBuffer: WebGLBuffer | null = null;
  private uniforms: Uniforms | null = null;
  private anisoExt: EXT_texture_filter_anisotropic | null = null;
  private maxAniso = 1;

  private textures = new Map<string, WebGLTexture>();
  private activeKeys: [string, string, string, string] | null = null;
  private activeAspects: [number, number, number, number] = [1, 1, 1, 1];
  private enabled = false;
  private fit: SpaceWallFit = "center";

  constructor(canvas: HTMLCanvasElement) {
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
      gl.getExtension("EXT_texture_filter_anisotropic") ||
      gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
    if (anisoExt) {
      this.anisoExt = anisoExt;
      this.maxAniso = Math.min(8, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1);
    }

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
      uFloorY: gl.getUniformLocation(program, "uFloorY"),
      uTopY: gl.getUniformLocation(program, "uTopY"),
      uWall0: gl.getUniformLocation(program, "uWall0"),
      uWall1: gl.getUniformLocation(program, "uWall1"),
      uWall2: gl.getUniformLocation(program, "uWall2"),
      uWall3: gl.getUniformLocation(program, "uWall3"),
      uImgAspects: gl.getUniformLocation(program, "uImgAspects"),
      uFitMode: gl.getUniformLocation(program, "uFitMode"),
      uDark: gl.getUniformLocation(program, "uDark"),
      uAccent: gl.getUniformLocation(program, "uAccent"),
    };

    gl.uniform1i(this.uniforms.uWall0, 0);
    gl.uniform1i(this.uniforms.uWall1, 1);
    gl.uniform1i(this.uniforms.uWall2, 2);
    gl.uniform1i(this.uniforms.uWall3, 3);
    gl.clearColor(0, 0, 0, 0);
  }

  get available(): boolean {
    return this.gl !== null && this.program !== null;
  }

  get hasWalls(): boolean {
    return this.available && this.enabled && this.activeKeys !== null;
  }

  private ensureTexture(asset: WallTextureAsset): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;
    const existing = this.textures.get(asset.key);
    if (existing) return existing;

    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, asset.canvas);
    // Hardware REPEAT horizontally for Repeat mode; clamp vertically so top/bottom never bleed.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.anisoExt && this.maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAniso);
    }
    gl.generateMipmap(gl.TEXTURE_2D);

    this.textures.set(asset.key, tex);
    return tex;
  }

  private pruneTextures() {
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

  setWalls(
    enabled: boolean,
    fit: SpaceWallFit,
    walls: readonly [WallTextureAsset, WallTextureAsset, WallTextureAsset, WallTextureAsset] | null,
  ): void {
    if (!this.available) return;
    this.enabled = enabled;
    this.fit = fit;
    if (!enabled || !walls) {
      this.activeKeys = null;
      this.clear();
      return;
    }

    for (const wall of walls) {
      this.ensureTexture(wall);
    }
    this.activeKeys = [walls[0].key, walls[1].key, walls[2].key, walls[3].key];
    this.activeAspects = [walls[0].aspect, walls[1].aspect, walls[2].aspect, walls[3].aspect];
    this.pruneTextures();
  }

  clear(): void {
    const gl = this.gl;
    if (!gl) return;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  render(cam: SpaceCamera, bounds: Bounds, dark: boolean, accentColor: string): SpaceRoomBounds | null {
    const gl = this.gl;
    const u = this.uniforms;
    if (!gl || !this.program || !u || !this.hasWalls || !this.activeKeys) {
      this.clear();
      return null;
    }

    const t0 = this.textures.get(this.activeKeys[0]);
    const t1 = this.textures.get(this.activeKeys[1]) ?? t0;
    const t2 = this.textures.get(this.activeKeys[2]) ?? t0;
    const t3 = this.textures.get(this.activeKeys[3]) ?? t0;
    if (!t0 || !t1 || !t2 || !t3) return null;

    const camPos = cam.position;
    const room = computeSpaceRoomBounds(bounds, camPos, cam.current.distance);

    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    const { f, r, u: up } = cam.basis();
    const accent = parseHexOrRgb(accentColor);

    gl.uniform2f(u.uResolution, cam.width, cam.height);
    gl.uniform1f(u.uFocal, cam.focal);
    gl.uniform3f(u.uForward, f.x, f.y, f.z);
    gl.uniform3f(u.uRight, r.x, r.y, r.z);
    gl.uniform3f(u.uUp, up.x, up.y, up.z);
    gl.uniform3f(u.uCamPos, camPos.x, camPos.y, camPos.z);

    gl.uniform2f(u.uRoomMin, room.minX, room.minZ);
    gl.uniform2f(u.uRoomMax, room.maxX, room.maxZ);
    gl.uniform1f(u.uFloorY, room.floorY);
    gl.uniform1f(u.uTopY, room.topY);

    gl.uniform4f(
      u.uImgAspects,
      this.activeAspects[0],
      this.activeAspects[1],
      this.activeAspects[2],
      this.activeAspects[3],
    );
    gl.uniform1i(u.uFitMode, FIT_MODE_TO_INT[this.fit]);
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

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return room;
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    for (const tex of this.textures.values()) {
      gl.deleteTexture(tex);
    }
    this.textures.clear();
    if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
    if (this.program) gl.deleteProgram(this.program);
    this.gl = null;
    this.program = null;
    this.quadBuffer = null;
    this.uniforms = null;
  }
}
