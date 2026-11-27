import { vi } from "vitest";
import { DEFAULT_SETTINGS, SETTINGS_KEY, createSettingsStore, type SettingsStorage } from "../../store/settings";
import { testWorld } from "../../testing/world";
import { SpaceEngine, type SpaceDom } from "../SpaceEngine";
import { createFakeClock } from "./fakeClock";

/**
 * Shared set-up for engine tests: an engine on a fake clock with in-memory settings,
 * and a stage DOM that accepts every call. Test files still mock
 * `@tauri-apps/api/event` themselves (vi.mock is hoisted per file).
 */

export function memoryStorage(
  initial: Record<string, string> = {},
): SettingsStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

export function engine(initial: Record<string, string> = { [SETTINGS_KEY]: JSON.stringify(DEFAULT_SETTINGS) }) {
  const storage = memoryStorage(initial);
  const settings = createSettingsStore(storage, { setTimeout: () => 0, clearTimeout: () => {} });
  const fake = createFakeClock();
  const e = new SpaceEngine({ settings, clock: fake.clock });
  e.camera.resize(1200, 800);
  e.setWorld(testWorld());
  return { e, settings, storage, fake };
}

/** A canvas context that accepts every call; enough for the renderer to run. */
export function fakeContext(): CanvasRenderingContext2D {
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => (prop === "canvas" ? { width: 1200, height: 800 } : () => new Proxy({}, handler)),
    set: () => true,
  };
  return new Proxy({}, handler) as CanvasRenderingContext2D;
}

export function fakeNode() {
  return { style: {} as Record<string, string>, hidden: true, classList: { toggle: vi.fn() } };
}

export function fakeDom(cardIds: string[]) {
  const cardNodes = new Map(cardIds.map((id) => [id, fakeNode()]));
  const stage = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
    focus: vi.fn(),
    setPointerCapture: vi.fn(),
    classList: { toggle: vi.fn() },
  };
  const dom = {
    stage,
    canvas: { getContext: () => fakeContext(), width: 0, height: 0 },
    skyboxCanvas: null,
    cardNodes,
    signNodes: new Map(),
    minimapMarker: { current: null },
    minimapCone: { current: null },
    zoomLabel: { current: { textContent: "" } },
    gesture: { current: null },
  };
  return { dom: dom as unknown as SpaceDom, cardNodes, stage, zoomLabel: dom.zoomLabel };
}
