import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  prettyWallpaperName,
  useAppearance,
  useWallpaperSettings,
  wallpaperBaseName,
  type WallpaperSource,
} from "../../../../media-dashboard";
import type { AppearanceMode } from "../../../../../theme/appearance";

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
export const SPACE_WALL_FIT_KEY = "pilpod-space-walls-fit:v1";

/** Power-of-two texture edge so WebGL 1.0 supports hardware REPEAT and full mipmaps. */
export const WALL_TEXTURE_SIZE = 1024;

export type WallTextureAsset = {
  key: string;
  canvas: HTMLCanvasElement;
  /** Original natural width / height ratio of the wallpaper before POT storage. */
  aspect: number;
};

export type SpaceWallState = {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  fit: SpaceWallFit;
  setFit: (fit: SpaceWallFit) => void;
  /** Four wall textures in [north (main), east (+1), south (+2), west (+3)] order, or null. */
  walls: readonly [WallTextureAsset, WallTextureAsset, WallTextureAsset, WallTextureAsset] | null;
  /** True when walls are enabled and textures are ready to render. */
  active: boolean;
  /** Friendly label of Wall 1 (the main view's wallpaper). */
  activeLabel: string | null;
  /** Number of wallpapers available in PilPod's active source. */
  availableCount: number;
  /** Wallpaper source ("default" built-in or "custom" user images). */
  source: WallpaperSource;
  prevWallpaper: () => void;
  nextWallpaper: () => void;
};

const VALID_FITS = new Set<string>(SPACE_WALL_FIT_OPTIONS.map((o) => o.id));

function readStoredEnabled(): boolean {
  try {
    const raw = localStorage.getItem(SPACE_WALL_ENABLED_KEY);
    if (raw === "0") return false;
    if (raw === "1") return true;
  } catch {
    /* private mode / SSR */
  }
  return true;
}

function writeStoredEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SPACE_WALL_ENABLED_KEY, enabled ? "1" : "0");
  } catch {
    /* persistence is optional */
  }
}

function readStoredFit(): SpaceWallFit {
  try {
    const raw = localStorage.getItem(SPACE_WALL_FIT_KEY);
    if (raw && VALID_FITS.has(raw)) return raw as SpaceWallFit;
  } catch {
    /* private mode / SSR */
  }
  return "center";
}

function writeStoredFit(fit: SpaceWallFit): void {
  try {
    localStorage.setItem(SPACE_WALL_FIT_KEY, fit);
  } catch {
    /* persistence is optional */
  }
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

function cacheKey(source: WallpaperSource, mode: AppearanceMode, name: string): string {
  return source === "custom" ? `custom:${name}` : `default:${mode}:${name}`;
}

const assetCache = new Map<string, Promise<WallTextureAsset | null>>();
const MAX_CACHE_ENTRIES = 20;

function pruneCacheIfNeeded() {
  while (assetCache.size > MAX_CACHE_ENTRIES) {
    const oldest = assetCache.keys().next().value;
    if (oldest === undefined) break;
    assetCache.delete(oldest);
  }
}

/**
 * Decode a wallpaper into a power-of-two `1024×1024` canvas while preserving its
 * exact natural aspect ratio (`aspect = width / height`). Storing as POT lets WebGL 1.0
 * use hardware `gl.REPEAT` and full trilinear mipmaps while the shader handles all
 * aspect-correct fit/alignment/repeat modes dynamically without re-decoding.
 */
async function decodeToWallCanvas(dataUrl: string, key: string): Promise<WallTextureAsset | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    const blob = await (await fetch(dataUrl)).blob();
    bitmap = await createImageBitmap(blob);
    const aspect = Math.max(0.05, bitmap.width / Math.max(1, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = WALL_TEXTURE_SIZE;
    canvas.height = WALL_TEXTURE_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, WALL_TEXTURE_SIZE, WALL_TEXTURE_SIZE);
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
      return await decodeToWallCanvas(raw, key);
    } catch (err) {
      console.error("[space-wallpaper] failed to load wallpaper:", err);
      return null;
    }
  })();

  assetCache.set(key, task);
  pruneCacheIfNeeded();

  const resolved = await task;
  if (!resolved) assetCache.delete(key);
  return resolved;
}

/**
 * Loads PilPod's wallpapers for the 4 surrounding 3D Space walls:
 * Wall 0 always matches the main view's active wallpaper (`i`), and the other 3
 * walls show `i + 1`, `i + 2`, and `i + 3` from PilPod's wallpaper list.
 *
 * Uses `useWallpaperSettings` (never `useWallpaper`) so Sky never starts a
 * duplicate auto-switch timer alongside the dashboard.
 */
export function useSpaceWallpapers(enabledInView = true): SpaceWallState {
  const { appearance } = useAppearance();
  const wp = useWallpaperSettings();
  const [enabled, setEnabledState] = useState<boolean>(readStoredEnabled);
  const [fit, setFitState] = useState<SpaceWallFit>(readStoredFit);
  const [walls, setWalls] = useState<
    readonly [WallTextureAsset, WallTextureAsset, WallTextureAsset, WallTextureAsset] | null
  >(null);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    writeStoredEnabled(next);
  }, []);

  const setFit = useCallback((next: SpaceWallFit) => {
    setFitState(next);
    writeStoredFit(next);
  }, []);

  const wallNames = useMemo(
    () => resolveSpaceWallNames(enabled, wp.names, wp.current),
    [enabled, wp.names, wp.current],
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

  const primaryName = wallNames?.[0] ?? null;
  const activeLabel = useMemo(() => {
    if (!primaryName) return null;
    const base = wallpaperBaseName(primaryName);
    return base ? prettyWallpaperName(base) : null;
  }, [primaryName]);

  // Prev / Next always advance the main view's wallpaper so Wall 0 = main view and Walls 1..3 = +1, +2, +3.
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

  return useMemo(
    () => ({
      enabled,
      setEnabled,
      fit,
      setFit,
      walls,
      active: enabled && walls !== null,
      activeLabel,
      availableCount: wp.names.length,
      source: wp.source,
      prevWallpaper,
      nextWallpaper,
    }),
    [enabled, setEnabled, fit, setFit, walls, activeLabel, wp.names.length, wp.source, prevWallpaper, nextWallpaper],
  );
}
