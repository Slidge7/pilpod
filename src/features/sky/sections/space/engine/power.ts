/**
 * Space's power mode, from what the user can see and do (plans/SPACE_ENGINE.md §5).
 *
 * | Mode       | When                                             | Frames                          |
 * | ---------- | ------------------------------------------------ | ------------------------------- |
 * | frozen     | Sky minimised (dormant) or another section open  | none                            |
 * | background | Sky visible but not focused                      | motion only; ambient <= 8 fps   |
 * | idle       | focused, nothing moving                          | one, then none; ambient <= 10   |
 * | active     | focused, camera or a card moving                 | display rate                    |
 *
 * "Ambient" is the playing pulse and sonar. Kept alive while visible, capped at
 * 10 fps focused and 8 fps unfocused (SPACE-106) so idle playback uses minimal GPU.
 */

export type PowerMode = "frozen" | "background" | "idle" | "active";

export type PowerInputs = {
  /** Sky is minimised (`shared/dormant.ts`). */
  dormant: boolean;
  /** The Space section is the one on screen. */
  sectionActive: boolean;
  /** The Sky window has keyboard focus. */
  focused: boolean;
  /** The camera or a card moved in the last frame. */
  moving: boolean;
};

/** How continuous auto-circling behaves while the window is visible but unfocused. */
export type BackgroundOrbitPolicy = "full" | "throttle" | "pause";

export const DEFAULT_BACKGROUND_ORBIT_POLICY: BackgroundOrbitPolicy = "full";
export const DEFAULT_BACKGROUND_ORBIT_FPS = 20;

/** Frame-rate ceiling for ambient animation in each mode. 0 means none. */
export const AMBIENT_FPS: Record<PowerMode, number> = {
  frozen: 0,
  background: 8,
  idle: 10,
  active: 10,
};

/**
 * Frame-rate ceiling for continuous auto-orbit in `mode`:
 * - `null`: uncapped (display refresh rate)
 * - `0`: paused until focus returns
 * - `> 0`: capped at that many frames per second
 */
export function orbitFpsForMode(
  mode: PowerMode,
  policy: BackgroundOrbitPolicy = DEFAULT_BACKGROUND_ORBIT_POLICY,
  throttleFps: number = DEFAULT_BACKGROUND_ORBIT_FPS,
): number | null {
  if (mode === "frozen") return 0;
  if (mode !== "background") return null;
  if (policy === "pause") return 0;
  if (policy === "throttle") return Math.max(1, throttleFps);
  return null;
}

export function derivePowerMode(inputs: PowerInputs): PowerMode {
  if (inputs.dormant || !inputs.sectionActive) return "frozen";
  if (!inputs.focused) return "background";
  return inputs.moving ? "active" : "idle";
}

export type PowerController = {
  mode: () => PowerMode;
  update: (changes: Partial<PowerInputs>) => void;
  /** Called with the new mode on every change. Returns the unsubscribe. */
  subscribe: (listener: (mode: PowerMode) => void) => () => void;
};

export function createPowerController(initial: PowerInputs): PowerController {
  const inputs = { ...initial };
  let current = derivePowerMode(inputs);
  const listeners = new Set<(mode: PowerMode) => void>();

  return {
    mode: () => current,
    update(changes) {
      Object.assign(inputs, changes);
      const next = derivePowerMode(inputs);
      if (next === current) return;
      current = next;
      for (const listener of [...listeners]) listener(next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
