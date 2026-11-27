/**
 * Per-card motion (P4): how high a card floats above its place, how big it is, how much
 * it glows and how far it tilts, each eased toward a target every frame.
 *
 * Only cards that are moving or held away from rest have an entry; every other card is
 * at rest and costs nothing. The engine asks for frames while `step` reports change and
 * stops once every card has settled, so a still scene still draws 0 frames.
 *
 * Targets come from the rule table (engine/motion/rules.ts, SPACE-37); this module only
 * eases. Design: plans/SPACE_ENGINE.md §6.3.
 */

export type MotionValues = {
  /** World units above the card's own height. */
  lift: number;
  /** Multiplies the card's on-screen scale. */
  scale: number;
  /** 0 to 1. */
  glow: number;
  /** Degrees the card leans, in the screen plane. */
  tilt: number;
};

export const AT_REST: Readonly<MotionValues> = Object.freeze({ lift: 0, scale: 1, glow: 0, tilt: 0 });

/** Time for each value to cover half the remaining distance to its target. */
const HALF_LIFE_S: Readonly<MotionValues> = { lift: 0.14, scale: 0.14, glow: 0.14, tilt: 0.14 };

/**
 * Closer than this to the target counts as there (then snaps exactly): below what can be
 * seen, so the last frames of an exponential tail are not drawn for nothing.
 */
const SETTLE: Readonly<MotionValues> = { lift: 0.5, scale: 0.001, glow: 0.01, tilt: 0.05 };

const KEYS = ["lift", "scale", "glow", "tilt"] as const;

type Entry = { current: MotionValues; target: MotionValues };

const copy = (v: Readonly<MotionValues>): MotionValues => ({
  lift: v.lift,
  scale: v.scale,
  glow: v.glow,
  tilt: v.tilt,
});

const same = (a: Readonly<MotionValues>, b: Readonly<MotionValues>) =>
  a.lift === b.lift && a.scale === b.scale && a.glow === b.glow && a.tilt === b.tilt;

const atRest = (v: Readonly<MotionValues>) => same(v, AT_REST);

export class CardMotion {
  private readonly entries = new Map<string, Entry>();
  private unsettled = 0;

  /** This frame's values for a card, or null when it is at rest (most cards). */
  get(cardId: string): Readonly<MotionValues> | null {
    return this.entries.get(cardId)?.current ?? null;
  }

  /** Cards held away from rest or still moving. */
  get count(): number {
    return this.entries.size;
  }

  /** True while any card is still easing toward its target. */
  get moving(): boolean {
    return this.unsettled > 0;
  }

  /**
   * Where a card should go. Returns true when this starts motion (the caller asks for a
   * frame); setting the same target again, or rest for a card at rest, returns false.
   */
  setTarget(cardId: string, target: Readonly<MotionValues>): boolean {
    const entry = this.entries.get(cardId);
    if (!entry) {
      if (atRest(target)) return false;
      this.entries.set(cardId, { current: copy(AT_REST), target: copy(target) });
      this.unsettled++;
      return true;
    }
    if (same(entry.target, target)) return false;
    const wasSettled = same(entry.current, entry.target);
    entry.target = copy(target);
    if (wasSettled) this.unsettled++;
    return true;
  }

  /**
   * Ease every moving card by `dt` seconds (`instant` jumps to the targets, for reduced
   * motion). Returns true when any value changed this frame. Cards back at rest are
   * dropped. No allocation.
   */
  step(dt: number, instant = false): boolean {
    if (this.unsettled === 0) return false;
    let changed = false;
    let unsettled = 0;
    for (const [id, entry] of this.entries) {
      const { current, target } = entry;
      if (same(current, target)) continue;
      changed = true;
      let settled = true;
      for (const key of KEYS) {
        const to = target[key];
        const from = current[key];
        if (from === to) continue;
        const next = instant ? to : to + (from - to) * Math.pow(0.5, dt / HALF_LIFE_S[key]);
        if (Math.abs(next - to) <= SETTLE[key]) {
          current[key] = to;
        } else {
          current[key] = next;
          settled = false;
        }
      }
      if (!settled) unsettled++;
      else if (atRest(target)) this.entries.delete(id);
    }
    this.unsettled = unsettled;
    return changed;
  }

  /** Forget cards that are no longer in the world. */
  retain(isKept: (cardId: string) => boolean): void {
    for (const [id, entry] of this.entries) {
      if (isKept(id)) continue;
      if (!same(entry.current, entry.target)) this.unsettled--;
      this.entries.delete(id);
    }
  }
}
