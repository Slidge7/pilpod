import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  LEGACY_KEYS,
  SETTINGS_KEY,
  createSettingsStore,
  hasStoredSpaceSettings,
  loadSettings,
  validateSettings,
  type SettingsStorage,
} from "../settings";

function memoryStorage(initial: Record<string, string> = {}): SettingsStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

/** Timers that run only when the test says so. */
function manualTimers() {
  const pending = new Map<number, () => void>();
  let next = 1;
  return {
    setTimeout: (callback: () => void) => {
      const id = next++;
      pending.set(id, callback);
      return id;
    },
    clearTimeout: (id: unknown) => {
      pending.delete(id as number);
    },
    runAll: () => {
      for (const [id, callback] of [...pending]) {
        pending.delete(id);
        callback();
      }
    },
    count: () => pending.size,
  };
}

const everyLegacyKey = {
  [LEGACY_KEYS.layout]: JSON.stringify({ "tab:1": { x: 40, z: 60 }, "tab:2": { x: 0, y: 320, z: 20 } }),
  [LEGACY_KEYS.camera]: JSON.stringify({ x: 1, y: 140, z: 2, yaw: 0.4, pitch: 0.7, distance: 2400 }),
  [LEGACY_KEYS.aerialPreset]: "high",
  [LEGACY_KEYS.aerialSpeed]: "slow",
  [LEGACY_KEYS.aerialReverse]: "1",
  [LEGACY_KEYS.wallsEnabled]: "0",
  [LEGACY_KEYS.wallsShape]: "cylinder",
  [LEGACY_KEYS.wallsFit]: "mirror",
  [LEGACY_KEYS.domeSelection]: "aurora.jpg",
  [LEGACY_KEYS.domeCustomPath]: "C:\\pics\\sky.jpg",
  [LEGACY_KEYS.domeSource]: "custom",
  [LEGACY_KEYS.domeYaw]: "135",
  [LEGACY_KEYS.domeHorizon]: "-12",
};

describe("Space settings migration", () => {
  it("keeps every old setting: layout, camera, aerial and walls", () => {
    const { settings, migrated } = loadSettings(memoryStorage(everyLegacyKey));
    expect(migrated).toBe(true);
    expect(settings).toEqual({
      layout: { "tab:1": { x: 40, z: 60 }, "tab:2": { x: 0, y: 320, z: 20 } },
      camera: { x: 1, y: 140, z: 2, yaw: 0.4, pitch: 0.7, distance: 2400 },
      aerial: { preset: "high", speed: "slow", reverse: true },
      walls: {
        enabled: false,
        shape: "cylinder",
        fit: "mirror",
        wallSource: "default",
        wallSelection: null,
        wallCustomPaths: [],
        domeSelection: "aurora.jpg",
        domeCustomPath: "C:\\pics\\sky.jpg",
        domeSource: "custom",
        domeYawDeg: 135,
        domeHorizonDeg: -12,
      },
    });
  });

  it("gives today's defaults to a user with nothing saved", () => {
    expect(loadSettings(memoryStorage()).settings).toEqual(DEFAULT_SETTINGS);
  });

  it("writes the new record once and leaves the old keys in place", () => {
    const storage = memoryStorage(everyLegacyKey);
    createSettingsStore(storage);
    expect(JSON.parse(storage.data[SETTINGS_KEY]).aerial.preset).toBe("high");
    for (const [key, value] of Object.entries(everyLegacyKey)) expect(storage.data[key]).toBe(value);

    // Later changes to old keys are no longer read.
    storage.data[LEGACY_KEYS.aerialPreset] = "top";
    expect(loadSettings(storage).settings.aerial.preset).toBe("high");
  });

  it("drops only the bad values, field by field", () => {
    const { settings } = loadSettings(
      memoryStorage({
        [LEGACY_KEYS.layout]: JSON.stringify({ ok: { x: 1, z: 2 }, bad: { x: "no", z: 2 }, alsoBad: 7 }),
        [LEGACY_KEYS.camera]: JSON.stringify({ x: 1, y: 2, z: 3, yaw: 0, pitch: null, distance: 9 }),
        [LEGACY_KEYS.aerialPreset]: "sideways",
        [LEGACY_KEYS.wallsShape]: "pyramid",
        [LEGACY_KEYS.domeYaw]: "abc",
        [LEGACY_KEYS.domeHorizon]: "99",
      }),
    );
    expect(settings.layout).toEqual({ ok: { x: 1, z: 2 } });
    expect(settings.camera).toBeNull();
    expect(settings.aerial.preset).toBe("aerial");
    expect(settings.walls.shape).toBe("dome");
    expect(settings.walls.domeYawDeg).toBe(0);
    expect(settings.walls.domeHorizonDeg).toBe(30);
  });

  it("survives a corrupt record or a broken storage", () => {
    expect(loadSettings(memoryStorage({ [SETTINGS_KEY]: "{not json" })).migrated).toBe(true);
    const broken: SettingsStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => createSettingsStore(broken).update((s) => ({ ...s, camera: null }))).not.toThrow();
  });

  it("fills missing fields of a stored record with defaults", () => {
    expect(validateSettings({ aerial: { speed: "fast" } }).aerial).toEqual({
      preset: "aerial",
      speed: "fast",
      reverse: false,
    });
  });
});

describe("Space settings store", () => {
  it("updates memory at once and storage once per batch", () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify(DEFAULT_SETTINGS) });
    const timers = manualTimers();
    const store = createSettingsStore(storage, timers);
    let notified = 0;
    store.subscribe(() => notified++);

    for (let i = 0; i < 50; i++) {
      store.update((s) => ({ ...s, layout: { ...s.layout, "tab:1": { x: i, z: i } } }));
    }
    expect(store.get().layout["tab:1"]).toEqual({ x: 49, z: 49 });
    expect(notified).toBe(50);
    expect(timers.count()).toBe(1);
    expect(JSON.parse(storage.data[SETTINGS_KEY]).layout).toEqual({});

    timers.runAll();
    expect(JSON.parse(storage.data[SETTINGS_KEY]).layout["tab:1"]).toEqual({ x: 49, z: 49 });
  });

  it("flush writes a waiting change immediately", () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify(DEFAULT_SETTINGS) });
    const timers = manualTimers();
    const store = createSettingsStore(storage, timers);
    store.update((s) => ({ ...s, aerial: { ...s.aerial, reverse: true } }));
    store.flush();
    expect(JSON.parse(storage.data[SETTINGS_KEY]).aerial.reverse).toBe(true);
    expect(timers.count()).toBe(0);
  });

  it("ignores an update that returns the same object", () => {
    const store = createSettingsStore(memoryStorage(), manualTimers());
    let notified = 0;
    store.subscribe(() => notified++);
    store.update((s) => s);
    expect(notified).toBe(0);
  });

  it("calls onWrite on debounced/flushed writes and supports hydrate before local edits", () => {
    const storage = memoryStorage();
    const timers = manualTimers();
    const written: string[] = [];
    const store = createSettingsStore(storage, { ...timers, onWrite: (json) => written.push(json) });

    // Hydrate from disk before any local edit updates memory and notifies subscribers.
    let notified = 0;
    store.subscribe(() => notified++);
    store.hydrate({
      walls: { wallSource: "custom", wallSelection: "C:\\w\\1.jpg", wallCustomPaths: ["C:\\w\\1.jpg", 42] },
    });
    expect(notified).toBe(1);
    expect(store.get().walls.wallSource).toBe("custom");
    expect(store.get().walls.wallCustomPaths).toEqual(["C:\\w\\1.jpg"]);

    // Local edits take precedence over any late hydrate and trigger onWrite on flush.
    store.update((s) => ({ ...s, aerial: { ...s.aerial, speed: "fast" } }));
    store.hydrate({ aerial: { speed: "slow" } });
    expect(store.get().aerial.speed).toBe("fast");
    store.flush();
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0]).aerial.speed).toBe("fast");
  });

  it("detects whether storage holds any saved or legacy Space settings", () => {
    expect(hasStoredSpaceSettings(memoryStorage())).toBe(false);
    expect(hasStoredSpaceSettings(memoryStorage({ [SETTINGS_KEY]: "{}" }))).toBe(true);
    expect(hasStoredSpaceSettings(memoryStorage({ [LEGACY_KEYS.camera]: "{}" }))).toBe(true);
  });
});
