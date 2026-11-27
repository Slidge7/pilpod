import { CARD_HEIGHT, CARD_WIDTH } from "../../lib/layout";

/**
 * A card lifted out of the 3D scene to face the user, big, for its live page
 * (plans/SPACE_ENGINE.md §6.1, SPACE-43).
 *
 * The camera flies to the card (focusCard) while the card's DOM box grows from where
 * the scene puts it to the presentation box: centred in the stage, as large as the
 * HUD allows, with the card's own proportions. Leaving runs it backwards. The live
 * webview is placed over the box once everything has settled.
 */

export type Rect = { x: number; y: number; width: number; height: number };

export type Presentation = {
  cardId: string;
  /** 0 = in the scene, 1 = presented. Linear in time; eased when applied. */
  progress: number;
  /** Where progress is heading. */
  goal: 0 | 1;
  /** Reached 1 with the camera at rest. From then on, moving the camera leaves. */
  settled: boolean;
};

/** Seconds from the scene to the presentation box (and back). */
export const PRESENT_SECONDS = 0.45;

/** Room kept clear around the box for the HUD: search bar, dock, camera pod (stage px). */
export const PRESENT_MARGIN = { top: 84, bottom: 104, side: 96 };

export const easeInOut = (x: number): number => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

/** The presentation box for a stage of this size (stage px). */
export function presentationBox(stageWidth: number, stageHeight: number): Rect {
  const availWidth = Math.max(1, stageWidth - PRESENT_MARGIN.side * 2);
  const availHeight = Math.max(1, stageHeight - PRESENT_MARGIN.top - PRESENT_MARGIN.bottom);
  const scale = Math.min(availWidth / CARD_WIDTH, availHeight / CARD_HEIGHT);
  const width = CARD_WIDTH * scale;
  const height = CARD_HEIGHT * scale;
  return {
    x: stageWidth / 2 - width / 2,
    y: PRESENT_MARGIN.top + availHeight / 2 - height / 2,
    width,
    height,
  };
}

export function lerpRect(from: Rect, to: Rect, t: number): Rect {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    width: from.width + (to.width - from.width) * t,
    height: from.height + (to.height - from.height) * t,
  };
}

/**
 * Advance one frame. Returns whether it is still animating. Reduced motion jumps
 * straight to the goal.
 */
export function stepPresentation(p: Presentation, dt: number, reducedMotion: boolean): boolean {
  if (reducedMotion) p.progress = p.goal;
  else if (p.progress < p.goal) p.progress = Math.min(1, p.progress + dt / PRESENT_SECONDS);
  else if (p.progress > p.goal) p.progress = Math.max(0, p.progress - dt / PRESENT_SECONDS);
  return p.progress !== p.goal;
}
