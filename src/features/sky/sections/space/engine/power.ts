/**
 * Space's power mode, from what the user can see and do (plans/SPACE_ENGINE.md §5).
 *
 * | Mode       | When                                             | Frames                          |
 * | ---------- | ------------------------------------------------ | ------------------------------- |
 * | frozen     | Sky minimised (dormant) or another section open  | none                            |
 * | background | Sky visible but not focused                      | motion only; ambient <= 20 fps  |
 * | idle       | focused, nothing moving                          | one, then none; ambient <= 30   |
 * | active     | focused, camera or a card moving                 | display rate                    |
 *
 * "Ambient" is the playing pulse and sonar. The owner chose to keep it running
 * while Sky is visible but unfocused (SPACE-47), at most 20 fps.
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

/** Frame-rate ceiling for ambient animation in each mode. 0 means none. */
export const AMBIENT_FPS: Record<PowerMode, number> = {
  frozen: 0,
  background: 20,
  idle: 30,
  active: 30,
};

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
