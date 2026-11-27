import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import type { PowerMode } from "../power";
import { PluginHost } from "../plugins/host";
import type { PluginFrame, SpacePlugin, SpacePluginContext } from "../plugins/types";
import { buildSpaceWorld } from "../../lib/layout";
import { engine, fakeDom } from "./harness";

/** A plugin that records what it is told. */
function recorder(id = "test") {
  const log = {
    frames: [] as PluginFrame[],
    modes: [] as PowerMode[],
    disposed: 0,
    context: null as SpacePluginContext | null,
  };
  const factory = (context: SpacePluginContext): SpacePlugin => {
    log.context = context;
    return {
      id,
      onFrame: (frame) => void log.frames.push({ ...frame }),
      onModeChange: (mode) => void log.modes.push(mode),
      dispose: () => void (log.disposed += 1),
    };
  };
  return { log, factory };
}

const context: SpacePluginContext = {
  world: () => ({ towns: [], areas: [], cards: [], bounds: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 } }),
  camera: {
    current: {} as never,
    goal: {} as never,
    width: 1,
    height: 1,
    project: () => ({ x: 0, y: 0, scale: 1, depth: 1, visible: true }),
    position: { x: 0, y: 0, z: 0 },
  },
  mode: () => "idle",
  requestFrame: () => {},
  cardRect: () => null,
  stageRect: () => null,
  presentCard: () => {},
  presentedCardId: () => null,
  presentBox: () => ({ x: 0, y: 0, width: 1, height: 1 }),
  room: () => null,
};

describe("PluginHost", () => {
  it("forwards frames and mode changes, and disposes once on removal", () => {
    const host = new PluginHost(context);
    const { log, factory } = recorder();
    const remove = host.add(factory);

    host.setMode("idle");
    host.setMode("idle");
    host.frame({ dt: 0.016, time: 1, cameraMoving: false, moving: false });
    expect(log.modes).toEqual(["idle"]);
    expect(log.frames).toEqual([{ dt: 0.016, time: 1, cameraMoving: false, moving: false }]);

    remove();
    remove();
    host.frame({ dt: 0.016, time: 2, cameraMoving: false, moving: false });
    expect(log.disposed).toBe(1);
    expect(log.frames).toHaveLength(1);
    expect(host.ids()).toEqual([]);
  });

  it("tells a plugin added while on screen the current mode", () => {
    const host = new PluginHost(context);
    host.setMode("background");
    const { log, factory } = recorder();
    host.add(factory);
    expect(log.modes).toEqual(["background"]);
  });

  it("replaces a plugin added again with the same id", () => {
    const host = new PluginHost(context);
    const first = recorder("webview");
    const second = recorder("webview");
    host.add(first.factory);
    host.add(second.factory);
    expect(first.log.disposed).toBe(1);
    expect(host.ids()).toEqual(["webview"]);
  });

  it("takes out a plugin that throws, and the others keep running", () => {
    const report = vi.fn();
    const host = new PluginHost(context, report);
    const dispose = vi.fn();
    host.add(() => ({
      id: "broken",
      onFrame: () => {
        throw new Error("boom");
      },
      dispose,
    }));
    const { log, factory } = recorder("ok");
    host.add(factory);

    host.frame({ dt: 0.016, time: 1, cameraMoving: false, moving: false });
    host.frame({ dt: 0.016, time: 2, cameraMoving: false, moving: false });

    expect(report).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(host.ids()).toEqual(["ok"]);
    expect(log.frames).toHaveLength(2);
  });

  it("a dispose that throws does not stop the others being disposed", () => {
    const report = vi.fn();
    const host = new PluginHost(context, report);
    const { log, factory } = recorder("a");
    host.add(factory);
    host.add(() => ({
      id: "b",
      dispose: () => {
        throw new Error("boom");
      },
    }));
    host.disposeAll();
    expect(report).toHaveBeenCalledTimes(1);
    expect(log.disposed).toBe(1);
    expect(host.ids()).toEqual([]);
  });
});

describe("SpaceEngine plugins", () => {
  it("a trivial plugin runs with the engine and is disposed cleanly", () => {
    const { e, fake } = engine();
    const { log, factory } = recorder();
    e.addPlugin(factory);
    expect(e.pluginIds()).toEqual(["test"]);
    expect(log.context?.mode()).toBe("frozen");

    // Attached: the plugin learns the mode and sees the first frame.
    const { dom } = fakeDom(e.getWorld().cards.map((c) => c.id));
    e.attach(dom);
    fake.tick();
    expect(log.modes[0]).not.toBe("frozen");
    expect(log.frames.length).toBeGreaterThan(0);
    expect(log.context?.world()).toBe(e.getWorld());
    const card = e.getWorld().cards[0];
    expect(log.context?.camera.project(card)).toEqual(e.camera.project(card));

    // At rest nothing is drawn until the plugin asks (an empty world: no playing pulse).
    e.setWorld(buildSpaceWorld([], [], []));
    fake.advance(2000);
    const drawn = log.frames.length;
    fake.advance(100);
    expect(log.frames.length).toBe(drawn);
    log.context?.requestFrame();
    fake.tick();
    expect(log.frames.length).toBe(drawn + 1);

    // Detached: frozen, and no frames even when asked.
    e.detach();
    expect(log.modes[log.modes.length - 1]).toBe("frozen");
    log.context?.requestFrame();
    fake.advance(100);
    expect(log.frames.length).toBe(drawn + 1);

    e.dispose();
    expect(log.disposed).toBe(1);
    expect(e.pluginIds()).toEqual([]);
  });

  it("reports camera motion to plugins while the camera moves", () => {
    const { e, fake } = engine();
    const { log, factory } = recorder();
    e.addPlugin(factory);
    const { dom } = fakeDom([]);
    e.attach(dom);
    fake.advance(2000);
    log.frames.length = 0;

    e.zoomStep(3);
    fake.advance(300);
    expect(log.frames.some((f) => f.cameraMoving)).toBe(true);
    fake.advance(3000);
    expect(log.frames[log.frames.length - 1]?.cameraMoving).toBe(false);
  });
});
