import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  prettyWallpaperName,
  useAppearance,
  useWallpaperSettings,
  wallpaperBaseName,
  type WallpaperSource,
} from "../../../../media-dashboard";
import type { AppearanceMode } from "../../../../../theme/appearance";

export type SpaceWallShape = "dome" | "cylinder" | "box";

export const SPACE_WALL_SHAPE_OPTIONS: readonly {
  id: SpaceWallShape;
  label: string;
  title: string;
}[] = [
  {
    id: "dome",
    label: "360° Dome",
    title: "Seamless 360° equirectangular sky dome rising above the circular floor edge",
  },
  {
    id: "cylinder",
    label: "360° Ring",
    title: "Curved 360° panoramic cylinder wrapping 4 PilPod wallpapers around a circular floor",
  },
  {
    id: "box",
    label: "4 Walls",
    title: "4-wall square room wrapping PilPod's wallpapers",
  },
];

export type SpaceWallFit =
  | "bottom"
  | "center"
  | "top"
  | "repeat"
  | "mirror"
  | "fit"
  | "stretch";

export const SPACE_WALL_FIT_OPTIONS: readonly {
  id: SpaceWallFit;
  label: string;
  title: string;
}[] = [
  { id: "bottom", label: "Bottom", title: "Fill wall width, anchored to the floor edge" },
  { id: "center", label: "Center", title: "Fill wall, centered vertically and horizontally" },
  { id: "top", label: "Top", title: "Fill wall width, anchored to the top of the image" },
  { id: "repeat", label: "Repeat", title: "Keep full image height and repeat horizontally across the wall" },
  { id: "mirror", label: "Mirror", title: "Keep full image height and repeat with seamless mirrored edges" },
  { id: "fit", label: "Fit", title: "Show the entire image uncropped, resting on the floor edge" },
  { id: "stretch", label: "Stretch", title: "Stretch the full image to cover the entire wall" },
];

export const SPACE_WALL_ENABLED_KEY = "pilpod-space-walls-enabled:v1";
export const SPACE_WALL_SHAPE_KEY = "pilpod-space-walls-shape:v1";
export const SPACE_WALL_FIT_KEY = "pilpod-space-walls-fit:v1";
export const SPACE_DOME_SELECTION_KEY = "pilpod-space-dome-selection:v1";
export const SPACE_DOME_CUSTOM_PATH_KEY = "pilpod-space-dome-custom-path:v1";
export const SPACE_DOME_SOURCE_KEY = "pilpod-space-dome-source:v1";
export const SPACE_DOME_YAW_KEY = "pilpod-space-dome-yaw:v1";
export const SPACE_DOME_HORIZON_KEY = "pilpod-space-dome-horizon:v1";

/** Power-of-two texture edge for 4-wall & cylinder faces so WebGL 1.0 supports hardware REPEAT and full mipmaps. */
export const WALL_TEXTURE_SIZE = 1024;

/** Power-of-two 2:1 equirectangular texture dimensions for crisp 360° Dome rendering (~44 MB VRAM w/ mipmaps). */
export const DOME_TEXTURE_WIDTH = 4096;
export const DOME_TEXTURE_HEIGHT = 2048;

const DOME_IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "bmp", "gif"] as const;

export type WallTextureAsset = {
  key: string;
  canvas: HTMLCanvasElement;
  /** Original natural width / height ratio of the wallpaper before POT storage. */
  aspect: number;
};

export type SpaceDomeTarget = {
  source: "bundled" | "custom";
  key: string;
  value: string;
  label: string;
};

export type SpaceWallState = {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  shape: SpaceWallShape;
  setShape: (shape: SpaceWallShape) => void;
  fit: SpaceWallFit;
  setFit: (fit: SpaceWallFit) => void;
  /** Four wall textures in [north (main), east (+1), south (+2), west (+3)] order, or null. */
  walls: readonly [WallTextureAsset, WallTextureAsset, WallTextureAsset, WallTextureAsset] | null;
  /** Active 4096×2048 360° equirectangular panorama texture when in `dome` shape, or null. */
  dome: WallTextureAsset | null;
  /** Bundled 360° panorama filenames sorted alphabetically. */
  domeNames: readonly string[];
  /** Currently selected bundled 360° filename (or null if custom / none). */
  domeCurrent: string | null;
  /** True when a custom user 360° image from disk is active. */
  domeIsCustom: boolean;
  /** Active custom 360° image path, if any. */
  domeCustomPath: string | null;
  /** Horizontal rotation offset for 360° Dome in degrees (0..360). */
  domeYawDeg: number;
  setDomeYawDeg: (deg: number) => void;
  /** Horizon vertical elevation offset for 360° Dome in degrees (-30..30). */
  domeHorizonDeg: number;
  setDomeHorizonDeg: (deg: number) => void;
  selectDome: (name: string) => void;
  prevDome: () => void;
  nextDome: () => void;
  pickCustomDome: () => Promise<void>;
  clearCustomDome: () => void;
  /** True when walls/dome are enabled and textures are ready to render. */
  active: boolean;
  /** Friendly label of the active environment (360° Dome name or Wall 0 name). */
  activeLabel: string | null;
  /** Number of wallpapers available in PilPod's active 4-wall source. */
  availableCount: number;
  /** Wallpaper source ("default" built-in or "custom" user images) for 4-wall/cylinder modes. */
  source: WallpaperSource;
  prevWallpaper: () => void;
  nextWallpaper: () => void;
};

const VALID_SHAPES = new Set<string>(SPACE_WALL_SHAPE_OPTIONS.map((o) => o.id));
const VALID_FITS = new Set<string>(SPACE_WALL_FIT_OPTIONS.map((o) => o.id));

function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLS(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* persistence is optional */
  }
}

function readStoredEnabled(): boolean {
  const raw = readLS(SPACE_WALL_ENABLED_KEY);
  if (raw === "0") return false;
  if (raw === "1") return true;
  return true;
}

function readStoredShape(): SpaceWallShape {
  const raw = readLS(SPACE_WALL_SHAPE_KEY);
  if (raw && VALID_SHAPES.has(raw)) return raw as SpaceWallShape;
  return "dome";
}

function readStoredFit(): SpaceWallFit {
  const raw = readLS(SPACE_WALL_FIT_KEY);
  if (raw && VALID_FITS.has(raw)) return raw as SpaceWallFit;
  return "center";
}

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  const raw = readLS(key);
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Pick the 4 wallpapers for [north, east, south, west]:
 * - Wall 0 = main view's active wallpaper (index `i`, falling back to index `0` if off)
 * - Wall 1 = index `i + 1`
 * - Wall 2 = index `i + 2`
 * - Wall 3 = index `i + 3`
 * Wraps cleanly modulo `names.length`.
 */
export function resolveSpaceWallNames(
  enabled: boolean,
  names: readonly string[],
  current: string | null,
): readonly [string, string, string, string] | null {
  if (!enabled || names.length === 0) return null;
  const idx = current ? names.indexOf(current) : -1;
  const start = idx >= 0 ? idx : 0;
  const at = (offset: number) => names[(start + offset) % names.length];
  return [at(0), at(1), at(2), at(3)];
}

/**
 * Resolve which 360° equirectangular panorama should be loaded for `dome` mode.
 */
export function resolveSpaceDomeTarget(
  enabled: boolean,
  shape: SpaceWallShape,
  bundledNames: readonly string[],
  selectedBundled: string | null,
  customPath: string | null,
  useCustom: boolean,
): SpaceDomeTarget | null {
  if (!enabled || shape !== "dome") return null;
  if (useCustom && customPath) {
    return {
      source: "custom",
      key: `dome:custom:${customPath}`,
      value: customPath,
      label: prettyWallpaperName(customPath),
    };
  }
  if (bundledNames.length === 0) return null;
  const chosen = selectedBundled && bundledNames.includes(selectedBundled) ? selectedBundled : bundledNames[0];
  return {
    source: "bundled",
    key: `dome:bundled:${chosen}`,
    value: chosen,
    label: prettyWallpaperName(chosen),
  };
}

/**
 * Step forward or backward through bundled 360° panorama names with wraparound.
 */
export function stepSpaceDomeName(
  bundledNames: readonly string[],
  current: string | null,
  dir: 1 | -1,
): string | null {
  if (bundledNames.length === 0) return null;
  const idx = current ? bundledNames.indexOf(current) : -1;
  if (idx < 0) {
    return dir > 0 ? bundledNames[0] : bundledNames[bundledNames.length - 1];
  }
  return bundledNames[(idx + dir + bundledNames.length) % bundledNames.length];
}

function cacheKey(source: WallpaperSource, mode: AppearanceMode, name: string): string {
  return source === "custom" ? `custom:${name}` : `default:${mode}:${name}`;
}

const assetCache = new Map<string, Promise<WallTextureAsset | null>>();
const MAX_CACHE_ENTRIES = 20;

// Keep 360° 4096×2048 decoded canvas cache strictly bounded to 2 entries to minimize RAM & VRAM.
const domeAssetCache = new Map<string, Promise<WallTextureAsset | null>>();
const MAX_DOME_CACHE_ENTRIES = 2;

function pruneMap<T>(map: Map<string, T>, maxEntries: number) {
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Decode an image data URL into a power-of-two canvas while preserving its exact
 * natural aspect ratio (`aspect = width / height`). Storing as POT lets WebGL 1.0
 * use hardware `gl.REPEAT` and full trilinear mipmaps.
 */
async function decodeToPotCanvas(
  dataUrl: string,
  key: string,
  targetW: number,
  targetH: number,
): Promise<WallTextureAsset | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    const blob = await (await fetch(dataUrl)).blob();
    bitmap = await createImageBitmap(blob);
    const aspect = Math.max(0.05, bitmap.width / Math.max(1, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    return { key, canvas, aspect };
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

async function fetchWallAsset(
  source: WallpaperSource,
  mode: AppearanceMode,
  name: string,
): Promise<WallTextureAsset | null> {
  const key = cacheKey(source, mode, name);
  const existing = assetCache.get(key);
  if (existing) return existing;

  const task = (async () => {
    try {
      const raw =
        source === "custom"
          ? await invoke<string | null>("read_image_file", { path: name })
          : await invoke<string | null>("read_wallpaper", { mode, name });
      if (!raw) return null;
      return await decodeToPotCanvas(raw, key, WALL_TEXTURE_SIZE, WALL_TEXTURE_SIZE);
    } catch (err) {
      console.error("[space-wallpaper] failed to load wallpaper:", err);
      return null;
    }
  })();

  assetCache.set(key, task);
  pruneMap(assetCache, MAX_CACHE_ENTRIES);

  const resolved = await task;
  if (!resolved) assetCache.delete(key);
  return resolved;
}

async function fetchDomeAsset(target: SpaceDomeTarget): Promise<WallTextureAsset | null> {
  const existing = domeAssetCache.get(target.key);
  if (existing) {
    // Refresh LRU order
    domeAssetCache.delete(target.key);
    domeAssetCache.set(target.key, existing);
    return existing;
  }

  const task = (async () => {
    try {
      const raw =
        target.source === "custom"
          ? await invoke<string | null>("read_image_file", { path: target.value })
          : await invoke<string | null>("read_wallpaper_360", { name: target.value });
      if (!raw) return null;
      return await decodeToPotCanvas(raw, target.key, DOME_TEXTURE_WIDTH, DOME_TEXTURE_HEIGHT);
    } catch (err) {
      console.error("[space-wallpaper] failed to load 360° panorama:", err);
      return null;
    }
  })();

  domeAssetCache.set(target.key, task);
  pruneMap(domeAssetCache, MAX_DOME_CACHE_ENTRIES);

  const resolved = await task;
  if (!resolved) domeAssetCache.delete(target.key);
  return resolved;
}

/**
 * Loads PilPod's wallpapers and 360° equirectangular environments for the 3D Space view:
 * - In `dome` mode: loads the selected bundled 360° panorama (or custom user 360° image) at 4096×2048.
 * - In `cylinder` and `box` modes: Wall 0 matches the main view's active wallpaper (`i`), and
 *   Walls 1..3 show `i + 1`, `i + 2`, `i + 3` from PilPod's wallpaper list.
 *
 * Uses `useWallpaperSettings` (never `useWallpaper`) so Sky never starts a
 * duplicate auto-switch timer alongside the dashboard.
 */
export function useSpaceWallpapers(enabledInView = true): SpaceWallState {
  const { appearance } = useAppearance();
  const wp = useWallpaperSettings();
  const [enabled, setEnabledState] = useState<boolean>(readStoredEnabled);
  const [shape, setShapeState] = useState<SpaceWallShape>(readStoredShape);
  const [fit, setFitState] = useState<SpaceWallFit>(readStoredFit);
  const [walls, setWalls] = useState<
    readonly [WallTextureAsset, WallTextureAsset, WallTextureAsset, WallTextureAsset] | null
  >(null);

  const [domeNames, setDomeNames] = useState<string[]>([]);
  const [domeSelected, setDomeSelected] = useState<string | null>(() => readLS(SPACE_DOME_SELECTION_KEY) || null);
  const [domeCustomPath, setDomeCustomPath] = useState<string | null>(
    () => readLS(SPACE_DOME_CUSTOM_PATH_KEY) || null,
  );
  const [domeUseCustom, setDomeUseCustom] = useState<boolean>(() => readLS(SPACE_DOME_SOURCE_KEY) === "custom");
  const [domeYawDeg, setDomeYawDegState] = useState<number>(() => readStoredNumber(SPACE_DOME_YAW_KEY, 0, 0, 360));
  const [domeHorizonDeg, setDomeHorizonDegState] = useState<number>(() =>
    readStoredNumber(SPACE_DOME_HORIZON_KEY, 0, -30, 30),
  );
  const [dome, setDome] = useState<WallTextureAsset | null>(null);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    writeLS(SPACE_WALL_ENABLED_KEY, next ? "1" : "0");
  }, []);

  const setShape = useCallback((next: SpaceWallShape) => {
    setShapeState(next);
    writeLS(SPACE_WALL_SHAPE_KEY, next);
  }, []);

  const setFit = useCallback((next: SpaceWallFit) => {
    setFitState(next);
    writeLS(SPACE_WALL_FIT_KEY, next);
  }, []);

  const setDomeYawDeg = useCallback((deg: number) => {
    const norm = ((Math.round(deg) % 360) + 360) % 360;
    setDomeYawDegState(norm);
    writeLS(SPACE_DOME_YAW_KEY, String(norm));
  }, []);

  const setDomeHorizonDeg = useCallback((deg: number) => {
    const clamped = Math.max(-30, Math.min(30, Math.round(deg)));
    setDomeHorizonDegState(clamped);
    writeLS(SPACE_DOME_HORIZON_KEY, String(clamped));
  }, []);

  // Discover bundled 360° panoramas once.
  useEffect(() => {
    let cancelled = false;
    void invoke<string[]>("list_wallpapers_360")
      .then((list) => {
        if (cancelled) return;
        setDomeNames(Array.isArray(list) ? list : []);
      })
      .catch((err) => {
        console.error("[space-wallpaper] failed to list 360° panoramas:", err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ── 4-wall / Cylinder wallpaper loading ───────────────────────────────────
  const needsFourWalls = enabled && (shape === "box" || shape === "cylinder");
  const wallNames = useMemo(
    () => resolveSpaceWallNames(needsFourWalls, wp.names, wp.current),
    [needsFourWalls, wp.names, wp.current],
  );

  const wallSignature = wallNames ? `${wp.source}|${appearance}|${wallNames.join("|")}` : "";
  const latestNamesRef = useRef(wallNames);
  latestNamesRef.current = wallNames;

  useEffect(() => {
    if (!enabledInView) return;
    const targetNames = latestNamesRef.current;
    if (!targetNames) {
      setWalls(null);
      return;
    }

    let cancelled = false;
    const unique = Array.from(new Set(targetNames));

    void Promise.all(unique.map((name) => fetchWallAsset(wp.source, appearance, name))).then(
      (loaded) => {
        if (cancelled) return;
        const byName = new Map<string, WallTextureAsset>();
        unique.forEach((name, idx) => {
          const asset = loaded[idx];
          if (asset) byName.set(name, asset);
        });
        const fallback = loaded.find((item): item is WallTextureAsset => item !== null) ?? null;
        if (!fallback) {
          setWalls(null);
          return;
        }
        setWalls([
          byName.get(targetNames[0]) ?? fallback,
          byName.get(targetNames[1]) ?? fallback,
          byName.get(targetNames[2]) ?? fallback,
          byName.get(targetNames[3]) ?? fallback,
        ]);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [enabledInView, wallSignature, wp.source, appearance]);

  // ── 360° Dome panorama loading ────────────────────────────────────────────
  const domeTarget = useMemo(
    () =>
      resolveSpaceDomeTarget(
        enabled,
        shape,
        domeNames,
        domeSelected,
        domeCustomPath,
        domeUseCustom,
      ),
    [enabled, shape, domeNames, domeSelected, domeCustomPath, domeUseCustom],
  );

  const domeSignature = domeTarget ? domeTarget.key : "";
  const latestDomeTargetRef = useRef(domeTarget);
  latestDomeTargetRef.current = domeTarget;

  useEffect(() => {
    if (!enabledInView) return;
    const target = latestDomeTargetRef.current;
    if (!target) {
      setDome(null);
      return;
    }

    let cancelled = false;
    void fetchDomeAsset(target).then((asset) => {
      if (cancelled) return;
      if (!asset && target.source === "custom" && domeNames.length > 0) {
        // Custom file was moved or deleted; fall back cleanly to bundled 360° panoramas.
        setDomeUseCustom(false);
        writeLS(SPACE_DOME_SOURCE_KEY, "bundled");
        return;
      }
      setDome(asset);
    });

    return () => {
      cancelled = true;
    };
  }, [enabledInView, domeSignature, domeNames.length]);

  const selectDome = useCallback(
    (name: string) => {
      if (!enabled) setEnabled(true);
      if (shape !== "dome") setShape("dome");
      setDomeUseCustom(false);
      writeLS(SPACE_DOME_SOURCE_KEY, "bundled");
      setDomeSelected(name);
      writeLS(SPACE_DOME_SELECTION_KEY, name);
    },
    [enabled, setEnabled, shape, setShape],
  );

  const prevDome = useCallback(() => {
    if (!enabled) setEnabled(true);
    if (shape !== "dome") setShape("dome");
    const activeBundled = domeTarget?.source === "bundled" ? domeTarget.value : domeSelected;
    const next = stepSpaceDomeName(domeNames, activeBundled, -1);
    if (!next) return;
    setDomeUseCustom(false);
    writeLS(SPACE_DOME_SOURCE_KEY, "bundled");
    setDomeSelected(next);
    writeLS(SPACE_DOME_SELECTION_KEY, next);
  }, [enabled, setEnabled, shape, setShape, domeTarget, domeSelected, domeNames]);

  const nextDome = useCallback(() => {
    if (!enabled) setEnabled(true);
    if (shape !== "dome") setShape("dome");
    const activeBundled = domeTarget?.source === "bundled" ? domeTarget.value : domeSelected;
    const next = stepSpaceDomeName(domeNames, activeBundled, 1);
    if (!next) return;
    setDomeUseCustom(false);
    writeLS(SPACE_DOME_SOURCE_KEY, "bundled");
    setDomeSelected(next);
    writeLS(SPACE_DOME_SELECTION_KEY, next);
  }, [enabled, setEnabled, shape, setShape, domeTarget, domeSelected, domeNames]);

  const pickCustomDome = useCallback(async () => {
    try {
      const picked = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "360° Equirectangular Images", extensions: [...DOME_IMAGE_EXTENSIONS] }],
      });
      if (!picked || typeof picked !== "string") return;
      if (!enabled) setEnabled(true);
      if (shape !== "dome") setShape("dome");
      setDomeCustomPath(picked);
      writeLS(SPACE_DOME_CUSTOM_PATH_KEY, picked);
      setDomeUseCustom(true);
      writeLS(SPACE_DOME_SOURCE_KEY, "custom");
    } catch (err) {
      console.error("[space-wallpaper] pickCustomDome failed:", err);
    }
  }, [enabled, setEnabled, shape, setShape]);

  const clearCustomDome = useCallback(() => {
    setDomeUseCustom(false);
    writeLS(SPACE_DOME_SOURCE_KEY, "bundled");
  }, []);

  const primaryWallName = wallNames?.[0] ?? null;
  const activeLabel = useMemo(() => {
    if (!enabled) return null;
    if (shape === "dome") {
      return domeTarget?.label ?? null;
    }
    if (!primaryWallName) return null;
    const base = wallpaperBaseName(primaryWallName);
    return base ? prettyWallpaperName(base) : null;
  }, [enabled, shape, domeTarget, primaryWallName]);

  // Prev / Next for 4-wall & Cylinder modes update the main view's wallpaper so Wall 0 = main view and Walls 1..3 = +1, +2, +3.
  const prevWallpaper = useCallback(() => {
    if (!enabled) setEnabled(true);
    if (!wp.current && wp.names.length > 1) {
      wp.select(wp.names[wp.names.length - 1]);
      return;
    }
    wp.prev();
  }, [enabled, setEnabled, wp]);

  const nextWallpaper = useCallback(() => {
    if (!enabled) setEnabled(true);
    if (!wp.current && wp.names.length > 1) {
      wp.select(wp.names[1]);
      return;
    }
    wp.next();
  }, [enabled, setEnabled, wp]);

  const domeCurrent = domeTarget?.source === "bundled" ? domeTarget.value : null;
  const domeIsCustom = domeTarget?.source === "custom";
  const active = enabled && (shape === "dome" ? dome !== null : walls !== null);

  return useMemo(
    () => ({
      enabled,
      setEnabled,
      shape,
      setShape,
      fit,
      setFit,
      walls,
      dome,
      domeNames,
      domeCurrent,
      domeIsCustom,
      domeCustomPath,
      domeYawDeg,
      setDomeYawDeg,
      domeHorizonDeg,
      setDomeHorizonDeg,
      selectDome,
      prevDome,
      nextDome,
      pickCustomDome,
      clearCustomDome,
      active,
      activeLabel,
      availableCount: wp.names.length,
      source: wp.source,
      prevWallpaper,
      nextWallpaper,
    }),
    [
      enabled,
      setEnabled,
      shape,
      setShape,
      fit,
      setFit,
      walls,
      dome,
      domeNames,
      domeCurrent,
      domeIsCustom,
      domeCustomPath,
      domeYawDeg,
      setDomeYawDeg,
      domeHorizonDeg,
      setDomeHorizonDeg,
      selectDome,
      prevDome,
      nextDome,
      pickCustomDome,
      clearCustomDome,
      active,
      activeLabel,
      wp.names.length,
      wp.source,
      prevWallpaper,
      nextWallpaper,
    ],
  );
}
