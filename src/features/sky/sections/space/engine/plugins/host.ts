import type { PowerMode } from "../power";
import type { PluginFrame, SpacePlugin, SpacePluginContext, SpacePluginFactory } from "./types";

/**
 * Keeps the engine's plugins: adds them, forwards frames and mode changes, and
 * disposes them. A plugin that throws is taken out and disposed, so one broken
 * feature can never stop Space from drawing.
 */
export class PluginHost {
  private readonly plugins: SpacePlugin[] = [];
  private mode: PowerMode = "frozen";

  constructor(
    private readonly context: SpacePluginContext,
    private readonly report: (message: string, error: unknown) => void = (message, error) =>
      console.error(message, error),
  ) {}

  /** Add a plugin. Returns a function that removes and disposes it. */
  add(factory: SpacePluginFactory): () => void {
    const plugin = factory(this.context);
    const existing = this.plugins.findIndex((p) => p.id === plugin.id);
    if (existing >= 0) this.remove(this.plugins[existing]);
    this.plugins.push(plugin);
    // A plugin added while Space is already on screen learns the mode at once.
    if (this.mode !== "frozen") this.call(plugin, "onModeChange", () => plugin.onModeChange?.(this.mode));
    return () => this.remove(plugin);
  }

  /** Ids of the plugins running now, in the order they were added. */
  ids(): string[] {
    return this.plugins.map((p) => p.id);
  }

  frame(frame: PluginFrame): void {
    // Index loop: a plugin removed during the loop shifts the rest down by one.
    for (let i = 0; i < this.plugins.length; i++) {
      const plugin = this.plugins[i];
      if (!plugin.onFrame) continue;
      if (!this.call(plugin, "onFrame", () => plugin.onFrame?.(frame))) i--;
    }
  }

  setMode(mode: PowerMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    for (const plugin of [...this.plugins]) {
      this.call(plugin, "onModeChange", () => plugin.onModeChange?.(mode));
    }
  }

  /** Dispose every plugin, newest first. */
  disposeAll(): void {
    while (this.plugins.length) this.remove(this.plugins[this.plugins.length - 1]);
  }

  private remove(plugin: SpacePlugin): void {
    const index = this.plugins.indexOf(plugin);
    if (index < 0) return;
    this.plugins.splice(index, 1);
    try {
      plugin.dispose();
    } catch (error) {
      this.report(`[space] plugin "${plugin.id}" failed to dispose`, error);
    }
  }

  /** Run one hook; on a throw, report it and take the plugin out. Returns false if it was removed. */
  private call(plugin: SpacePlugin, hook: string, run: () => void): boolean {
    try {
      run();
      return true;
    } catch (error) {
      this.report(`[space] plugin "${plugin.id}" threw in ${hook}; removed`, error);
      this.remove(plugin);
      return false;
    }
  }
}
