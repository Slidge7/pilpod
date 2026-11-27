import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  prettyWallpaperName,
  wallpaperBaseName,
  type WallpaperSource,
} from "../../../../media-dashboard";
import type { AppearanceMode } from "../../../../../theme/appearance";

import type { SpaceWallFit, SpaceWallShape } from "../lib/walls";
import { normalizeHorizon, normalizeYaw, spaceSettings, type SpaceWallSettings } from "../store/settings";
import { useSpaceSettings } from "../store/useSpaceSettings";
import { devMetrics } from "../dev/devMetrics";

// Re-exported for existing imports; defined in lib/walls.ts.
export { SPACE_WALL_FIT_OPTIONS, SPACE_WALL_SHAPE_OPTIONS, type SpaceWallFit, type SpaceWallShape } from "../lib/walls";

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
  /** Number of wallpapers available in Space's active 4-wall source. */
  availableCount: number;
  /** Wallpaper source ("default" built-in or "custom" user images) for 4-wall/cylinder modes. */
  source: WallpaperSource;
  prevWallpaper: () => void;
  nextWallpaper: () => void;
  /** Pick custom wall images for Space's own 4-wall/cylinder modes. */
  pickCustomWallpapers: () => Promise<void>;
  /** Switch Space's 4-wall/cylinder modes back to built-in wallpapers. */
  useBundledWallpapers: () => void;
};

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
export function stepSpaceDomeName(bundledNames: readonly string[], current: string | null, dir: 1 | -1): string | null {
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

/** Which Space image to load; mirrors the Rust `space_image_path` command. */
type SpaceImageRequest =
  | { source: "wallpaper"; mode: AppearanceMode; name: string }
  | { source: "wallpaper360"; name: string }
  | { source: "custom"; name: string };

let assetProtocolFailed = false;

/**
 * The image file's bytes. Loaded by the webview through the asset protocol
 * (SPACE-33): Rust checks the request and allows that one file, and the bytes stream
 * straight from disk, with no base64 string over IPC. If that fails (an older Rust
 * build without the command, or the protocol is off), falls back to the data-URL
 * commands. Returns null when the file does not exist.
 */
async function loadSpaceImage(request: SpaceImageRequest): Promise<{ blob: Blob; via: "asset" | "ipc" } | null> {
  if (!assetProtocolFailed && !devMetrics.getForceIpc()) {
    try {
      const path = await invoke<string | null>("space_image_path", {
        source: request.source,
        mode: request.source === "wallpaper" ? request.mode : null,
        name: request.name,
      });
      if (!path) return null;
      const response = await fetch(convertFileSrc(path));
      if (!response.ok) throw new Error(`asset protocol answered ${response.status}`);
      return { blob: await response.blob(), via: "asset" };
    } catch (err) {
      assetProtocolFailed = true;
      console.warn("[space-wallpaper] asset protocol unavailable, using IPC data URLs:", err);
    }
  }
  const raw =
    request.source === "custom"
      ? await invoke<string | null>("read_image_file", { path: request.name })
      : request.source === "wallpaper"
        ? await invoke<string | null>("read_wallpaper", { mode: request.mode, name: request.name })
        : await invoke<string | null>("read_wallpaper_360", { name: request.name });
  if (!raw) return null;
  return { blob: await (await fetch(raw)).blob(), via: "ipc" };
}

/**
 * Decode an image into a power-of-two canvas while preserving its exact natural
 * aspect ratio (`aspect = width / height`). Storing as POT lets WebGL 1.0 use
 * hardware `gl.REPEAT` and full trilinear mipmaps.
 */
async function decodeToPotCanvas(
  blob: Blob,
  key: string,
  targetW: number,
  targetH: number,
): Promise<WallTextureAsset | null> {
  let bitmap: ImageBitmap | null = null;
  try {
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
      const image = await loadSpaceImage(
        source === "custom" ? { source: "custom", name } : { source: "wallpaper", mode, name },
      );
      if (!image) return null;
      return await decodeToPotCanvas(image.blob, key, WALL_TEXTURE_SIZE, WALL_TEXTURE_SIZE);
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
      const started = performance.now();
      const image = await loadSpaceImage(
        target.source === "custom"
          ? { source: "custom", name: target.value }
          : { source: "wallpaper360", name: target.value },
      );
      if (!image) return null;
      const asset = await decodeToPotCanvas(image.blob, target.key, DOME_TEXTURE_WIDTH, DOME_TEXTURE_HEIGHT);
      devMetrics.recordDomeLoad({ ms: Math.round(performance.now() - started), via: image.via, label: target.label });
      return asset;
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

/** Read and follow the document's live dark/light class (works in any WebView2 environment). */
function useDocumentAppearance(): AppearanceMode {
  const read = (): AppearanceMode =>
    typeof document === "undefined" || document.documentElement.classList.contains("dark") ? "dark" : "light";
  const [mode, setMode] = useState<AppearanceMode>(read);
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const sync = () => setMode(read());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return mode;
}

/**
 * Loads Space's own independent wallpapers and 360° equirectangular environments:
 * - In `dome` mode: loads the selected bundled 360° panorama (or custom user 360° image) at 4096×2048.
 * - In `cylinder` and `box` modes: uses Space's own wall wallpaper source/selection (stored in
 *   SpaceWallSettings, completely independent of the Dashboard's wallpaper), assigning
 *   Wall 0 = active index `i`, Walls 1..3 = `i + 1`, `i + 2`, `i + 3`.
 */
export function useSpaceWallpapers(enabledInView = true): SpaceWallState {
  const appearance = useDocumentAppearance();
  // Persistent wall choices live in the Space settings store (store/settings.ts).
  const wallSettings = useSpaceSettings((settings) => settings.walls);
  const {
    enabled,
    shape,
    fit,
    wallSource,
    wallSelection,
    wallCustomPaths,
    domeCustomPath,
    domeYawDeg,
    domeHorizonDeg,
  } = wallSettings;
  const domeSelected = wallSettings.domeSelection;
  const domeUseCustom = wallSettings.domeSource === "custom";
  const updateWalls = useCallback((change: Partial<SpaceWallSettings>) => {
    spaceSettings().update((settings) => ({ ...settings, walls: { ...settings.walls, ...change } }));
  }, []);
  const [bundledWallNames, setBundledWallNames] = useState<string[]>([]);
  const [walls, setWalls] = useState<
    readonly [WallTextureAsset, WallTextureAsset, WallTextureAsset, WallTextureAsset] | null
  >(null);

  const [domeNames, setDomeNames] = useState<string[]>([]);
  const [dome, setDome] = useState<WallTextureAsset | null>(null);

  const setEnabled = useCallback((next: boolean) => updateWalls({ enabled: next }), [updateWalls]);
  const setShape = useCallback((next: SpaceWallShape) => updateWalls({ shape: next }), [updateWalls]);
  const setFit = useCallback((next: SpaceWallFit) => updateWalls({ fit: next }), [updateWalls]);
  const setDomeYawDeg = useCallback((deg: number) => updateWalls({ domeYawDeg: normalizeYaw(deg) }), [updateWalls]);
  const setDomeHorizonDeg = useCallback(
    (deg: number) => updateWalls({ domeHorizonDeg: normalizeHorizon(deg) }),
    [updateWalls],
  );

  // Discover bundled wallpapers and 360° panoramas once.
  useEffect(() => {
    let cancelled = false;
    void invoke<string[]>("list_wallpapers")
      .then((list) => {
        if (cancelled) return;
        setBundledWallNames(Array.isArray(list) ? list : []);
      })
      .catch((err) => {
        console.error("[space-wallpaper] failed to list bundled wallpapers:", err);
      });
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

  // ── 4-wall / Cylinder wallpaper loading (Space's own source) ──────────────
  const activeSource: WallpaperSource =
    wallSource === "custom" && wallCustomPaths.length > 0 ? "custom" : "default";
  const availableWallNames = activeSource === "custom" ? wallCustomPaths : bundledWallNames;
  const needsFourWalls = enabled && (shape === "box" || shape === "cylinder");
  const wallNames = useMemo(
    () => resolveSpaceWallNames(needsFourWalls, availableWallNames, wallSelection),
    [needsFourWalls, availableWallNames, wallSelection],
  );

  const wallSignature = wallNames ? `${activeSource}|${appearance}|${wallNames.join("|")}` : "";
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

    void Promise.all(unique.map((name) => fetchWallAsset(activeSource, appearance, name))).then((loaded) => {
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
    });

    return () => {
      cancelled = true;
    };
  }, [enabledInView, wallSignature, activeSource, appearance]);

  // ── 360° Dome panorama loading ────────────────────────────────────────────
  const domeTarget = useMemo(
    () => resolveSpaceDomeTarget(enabled, shape, domeNames, domeSelected, domeCustomPath, domeUseCustom),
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
        updateWalls({ domeSource: "bundled" });
        return;
      }
      setDome(asset);
    });

    return () => {
      cancelled = true;
    };
  }, [enabledInView, domeSignature, domeNames.length, updateWalls]);

  const selectDome = useCallback(
    (name: string) => {
      if (!enabled) setEnabled(true);
      if (shape !== "dome") setShape("dome");
      updateWalls({ domeSource: "bundled", domeSelection: name });
    },
    [enabled, setEnabled, shape, setShape, updateWalls],
  );

  const prevDome = useCallback(() => {
    if (!enabled) setEnabled(true);
    if (shape !== "dome") setShape("dome");
    const activeBundled = domeTarget?.source === "bundled" ? domeTarget.value : domeSelected;
    const next = stepSpaceDomeName(domeNames, activeBundled, -1);
    if (!next) return;
    updateWalls({ domeSource: "bundled", domeSelection: next });
  }, [enabled, setEnabled, shape, setShape, domeTarget, domeSelected, domeNames, updateWalls]);

  const nextDome = useCallback(() => {
    if (!enabled) setEnabled(true);
    if (shape !== "dome") setShape("dome");
    const activeBundled = domeTarget?.source === "bundled" ? domeTarget.value : domeSelected;
    const next = stepSpaceDomeName(domeNames, activeBundled, 1);
    if (!next) return;
    updateWalls({ domeSource: "bundled", domeSelection: next });
  }, [enabled, setEnabled, shape, setShape, domeTarget, domeSelected, domeNames, updateWalls]);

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
      updateWalls({ domeCustomPath: picked, domeSource: "custom" });
    } catch (err) {
      console.error("[space-wallpaper] pickCustomDome failed:", err);
    }
  }, [enabled, setEnabled, shape, setShape, updateWalls]);

  const clearCustomDome = useCallback(() => {
    updateWalls({ domeSource: "bundled" });
  }, [updateWalls]);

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

  // Prev / Next step through Space's own 4-wall/cylinder wallpaper list without touching Dashboard.
  const stepWall = useCallback(
    (dir: 1 | -1) => {
      if (!enabled) setEnabled(true);
      const next = stepSpaceDomeName(availableWallNames, wallSelection, dir);
      if (!next) return;
      updateWalls({ wallSelection: next });
    },
    [enabled, setEnabled, availableWallNames, wallSelection, updateWalls],
  );
  const prevWallpaper = useCallback(() => stepWall(-1), [stepWall]);
  const nextWallpaper = useCallback(() => stepWall(1), [stepWall]);

  const pickCustomWallpapers = useCallback(async () => {
    try {
      const picked = await open({
        multiple: true,
        directory: false,
        filters: [{ name: "Wall Images", extensions: [...DOME_IMAGE_EXTENSIONS] }],
      });
      const list = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
      if (list.length === 0) return;
      if (!enabled) setEnabled(true);
      updateWalls({ wallSource: "custom", wallCustomPaths: list, wallSelection: list[0] });
    } catch (err) {
      console.error("[space-wallpaper] pickCustomWallpapers failed:", err);
    }
  }, [enabled, setEnabled, updateWalls]);

  const useBundledWallpapers = useCallback(() => {
    updateWalls({ wallSource: "default", wallSelection: bundledWallNames[0] ?? null });
  }, [updateWalls, bundledWallNames]);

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
      availableCount: availableWallNames.length,
      source: activeSource,
      prevWallpaper,
      nextWallpaper,
      pickCustomWallpapers,
      useBundledWallpapers,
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
      availableWallNames.length,
      activeSource,
      prevWallpaper,
      nextWallpaper,
      pickCustomWallpapers,
      useBundledWallpapers,
    ],
  );
}
