import {
  AERIAL_SPEEDS,
  AERIAL_VIEW_PRESETS,
  type AerialSpeedId,
  type AerialViewPresetId,
  type CameraState,
} from "../lib/camera";
import type { CardPositions } from "../lib/layout";
import { SPACE_WALL_FIT_OPTIONS, SPACE_WALL_SHAPE_OPTIONS, type SpaceWallFit, type SpaceWallShape } from "../lib/walls";

/**
 * Everything Space remembers between visits, in one typed record under one key.
 *
 * Before this, 13 keys were read and written from three files, each with its own
 * try/catch. Now every value is validated on read (a bad value falls back to its
 * default, never breaks the rest), and writes are batched: a card drag or a camera
 * move updates memory at once and storage shortly after (`flush` forces it).
 *
 * The first time this runs for a user it copies the old per-key values in
 * (`LEGACY_KEYS`). The old keys are left untouched, so going back to an older build
 * still finds them. Saved layout, camera, aerial and walls settings are never reset.
 */

export const SETTINGS_KEY = "pilpod-space-settings:v1";

/** The keys used before the settings store, read once by the migration. */
export const LEGACY_KEYS = {
  layout: "pilpod-space-layout:v1",
  camera: "pilpod-space-camera:v2",
  aerialPreset: "pilpod-space-aerial-preset:v1",
  aerialSpeed: "pilpod-space-aerial-speed:v1",
  aerialReverse: "pilpod-space-aerial-reverse:v1",
  wallsEnabled: "pilpod-space-walls-enabled:v1",
  wallsShape: "pilpod-space-walls-shape:v1",
  wallsFit: "pilpod-space-walls-fit:v1",
  domeSelection: "pilpod-space-dome-selection:v1",
  domeCustomPath: "pilpod-space-dome-custom-path:v1",
  domeSource: "pilpod-space-dome-source:v1",
  domeYaw: "pilpod-space-dome-yaw:v1",
  domeHorizon: "pilpod-space-dome-horizon:v1",
} as const;

export type SpaceAerialSettings = {
  preset: AerialViewPresetId;
  speed: AerialSpeedId;
  reverse: boolean;
};

export type SpaceWallSettings = {
  enabled: boolean;
  shape: SpaceWallShape;
  fit: SpaceWallFit;
  domeSelection: string | null;
  domeCustomPath: string | null;
  domeSource: "bundled" | "custom";
  /** 0..359 */
  domeYawDeg: number;
  /** -30..30 */
  domeHorizonDeg: number;
};

export type SpaceSettings = {
  layout: CardPositions;
  camera: CameraState | null;
  aerial: SpaceAerialSettings;
  walls: SpaceWallSettings;
};

export const DEFAULT_SETTINGS: SpaceSettings = {
  layout: {},
  camera: null,
  aerial: { preset: "aerial", speed: "normal", reverse: false },
  walls: {
    enabled: true,
    shape: "dome",
    fit: "center",
    domeSelection: null,
    domeCustomPath: null,
    domeSource: "bundled",
    domeYawDeg: 0,
    domeHorizonDeg: 0,
  },
};

// ── Validation: every field on its own, falling back to its default ──────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const oneOf = <T extends string>(value: unknown, allowed: readonly { id: T }[], fallback: T): T =>
  typeof value === "string" && allowed.some((option) => option.id === value) ? (value as T) : fallback;

const finiteIn = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === "number" ? value : typeof value === "string" && value !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

const textOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

export function normalizeYaw(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}

export function normalizeHorizon(deg: number): number {
  return Math.max(-30, Math.min(30, Math.round(deg)));
}

export function validateLayout(value: unknown): CardPositions {
  if (!isRecord(value)) return {};
  const layout: CardPositions = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!isRecord(raw) || !Number.isFinite(raw.x) || !Number.isFinite(raw.z)) continue;
    const x = raw.x as number;
    const z = raw.z as number;
    layout[id] = Number.isFinite(raw.y) ? { x, y: raw.y as number, z } : { x, z };
  }
  return layout;
}

const CAMERA_FIELDS = ["x", "y", "z", "yaw", "pitch", "distance"] as const;

export function validateCamera(value: unknown): CameraState | null {
  if (!isRecord(value)) return null;
  if (!CAMERA_FIELDS.every((field) => Number.isFinite(value[field]))) return null;
  const camera = {} as CameraState;
  for (const field of CAMERA_FIELDS) camera[field] = value[field] as number;
  return camera;
}

export function validateSettings(value: unknown): SpaceSettings {
  const raw = isRecord(value) ? value : {};
  const aerial = isRecord(raw.aerial) ? raw.aerial : {};
  const walls = isRecord(raw.walls) ? raw.walls : {};
  const d = DEFAULT_SETTINGS;
  return {
    layout: validateLayout(raw.layout),
    camera: validateCamera(raw.camera),
    aerial: {
      preset: oneOf(aerial.preset, AERIAL_VIEW_PRESETS, d.aerial.preset),
      speed: oneOf(aerial.speed, AERIAL_SPEEDS, d.aerial.speed),
      reverse: typeof aerial.reverse === "boolean" ? aerial.reverse : d.aerial.reverse,
    },
    walls: {
      enabled: typeof walls.enabled === "boolean" ? walls.enabled : d.walls.enabled,
      shape: oneOf(walls.shape, SPACE_WALL_SHAPE_OPTIONS, d.walls.shape),
      fit: oneOf(walls.fit, SPACE_WALL_FIT_OPTIONS, d.walls.fit),
      domeSelection: textOrNull(walls.domeSelection),
      domeCustomPath: textOrNull(walls.domeCustomPath),
      domeSource: walls.domeSource === "custom" ? "custom" : "bundled",
      domeYawDeg: finiteIn(walls.domeYawDeg, 0, 360, d.walls.domeYawDeg),
      domeHorizonDeg: finiteIn(walls.domeHorizonDeg, -30, 30, d.walls.domeHorizonDeg),
    },
  };
}

// ── Storage ───────────────────────────────────────────────────────────────────

/** The part of `Storage` this module uses, so tests can pass a plain object. */
export type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

const read = (storage: SettingsStorage, key: string): string | null => {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

const parse = (raw: string | null): unknown => {
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

/** Build settings from the old per-key values (the one-time migration). */
export function readLegacySettings(storage: SettingsStorage): SpaceSettings {
  const get = (key: string) => read(storage, key);
  const enabled = get(LEGACY_KEYS.wallsEnabled);
  return validateSettings({
    layout: parse(get(LEGACY_KEYS.layout)),
    camera: parse(get(LEGACY_KEYS.camera)),
    aerial: {
      preset: get(LEGACY_KEYS.aerialPreset),
      speed: get(LEGACY_KEYS.aerialSpeed),
      reverse: get(LEGACY_KEYS.aerialReverse) === "1",
    },
    walls: {
      enabled: enabled === "0" ? false : enabled === "1" ? true : undefined,
      shape: get(LEGACY_KEYS.wallsShape),
      fit: get(LEGACY_KEYS.wallsFit),
      domeSelection: get(LEGACY_KEYS.domeSelection),
      domeCustomPath: get(LEGACY_KEYS.domeCustomPath),
      domeSource: get(LEGACY_KEYS.domeSource),
      domeYawDeg: get(LEGACY_KEYS.domeYaw),
      domeHorizonDeg: get(LEGACY_KEYS.domeHorizon),
    },
  });
}

/** Read the settings, migrating from the old keys when the new key is missing or unreadable. */
export function loadSettings(storage: SettingsStorage): { settings: SpaceSettings; migrated: boolean } {
  const stored = parse(read(storage, SETTINGS_KEY));
  if (isRecord(stored)) return { settings: validateSettings(stored), migrated: false };
  return { settings: readLegacySettings(storage), migrated: true };
}

export type SettingsStore = {
  get: () => SpaceSettings;
  /** Replace part of the settings. Memory updates at once; storage after `delayMs`. */
  update: (change: (current: SpaceSettings) => SpaceSettings) => void;
  /** Write now if a write is waiting. */
  flush: () => void;
  subscribe: (listener: () => void) => () => void;
};

export type SettingsStoreOptions = {
  delayMs?: number;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
};

export function createSettingsStore(storage: SettingsStorage, options: SettingsStoreOptions = {}): SettingsStore {
  const delayMs = options.delayMs ?? 400;
  const schedule = options.setTimeout ?? ((callback, ms) => globalThis.setTimeout(callback, ms));
  const cancel = options.clearTimeout ?? ((handle) => globalThis.clearTimeout(handle as number));
  const listeners = new Set<() => void>();
  const loaded = loadSettings(storage);
  let settings = loaded.settings;
  let timer: unknown = null;

  const write = () => {
    timer = null;
    try {
      storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* storage full or unavailable: settings still apply for this session */
    }
  };

  // Persist the migrated record once, so the old keys are read only the first time.
  if (loaded.migrated) write();

  return {
    get: () => settings,
    update(change) {
      const next = change(settings);
      if (next === settings) return;
      settings = next;
      if (timer === null) timer = schedule(write, delayMs);
      for (const listener of [...listeners]) listener();
    },
    flush() {
      if (timer === null) return;
      cancel(timer);
      write();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

let shared: SettingsStore | null = null;

/** The settings store for this window, created on first use. */
export function spaceSettings(): SettingsStore {
  if (!shared) {
    const storage: SettingsStorage =
      typeof localStorage === "undefined" ? { getItem: () => null, setItem: () => {} } : localStorage;
    shared = createSettingsStore(storage);
    if (typeof window !== "undefined") window.addEventListener("pagehide", () => shared?.flush());
  }
  return shared;
}
