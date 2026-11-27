/**
 * Which cards React mounts as real DOM cards (SPACE-29). A card is mounted once it
 * comes near the view and then stays mounted, hidden (display: none, so no style,
 * layout or paint) while off screen. Only up to MAX_DOM_CARDS are shown; everything
 * else is drawn on the canvas as a mini card.
 *
 * Why keep them: mounting a TabCard is the expensive part, not showing it. Measured in
 * P3 on the reference laptop, circling a browser among 1,000 test cards brings ~10 new
 * cards a second into view; mounting them (and unmounting them again 1.5 s after they
 * left) held the camera to 11–16 frames/s, while drawing every card on the canvas ran
 * at 51–56. Kept mounted, a card costs memory only.
 *
 * Each frame the engine passes the cards it would show in full plus the ones just
 * outside the view, best first. The set:
 * - always holds every card shown in full (up to MAX_DOM_CARDS), so nothing on screen
 *   waits for React;
 * - mounts cards near the edges ahead of time, so panning does not pop cards in, and
 *   keeps the ones already mounted before adding new ones;
 * - keeps a card that left for RETAIN_MS, so circling and flying back do not remount;
 * - never exceeds MOUNT_BUDGET (beyond it, cards not wanted lately are dropped first);
 * - publishes to React at most every PUBLISH_MS, except when a card shown in full is
 *   not mounted yet, which publishes on the next frame.
 */

import { devMetrics } from "../../dev/devMetrics";
import { SPACE_DEV_TOOLS } from "../../dev/devTools";

/** Cards shown in full at once (the renderer's budget). */
export const MAX_DOM_CARDS = 240;
/** Mounted cards at most. Covers 1,000 tabs; more than that and the least recently wanted go. */
export const MOUNT_BUDGET = 1200;
/** A card not wanted for this long is unmounted (Space open, camera elsewhere). */
export const RETAIN_MS = 10 * 60_000;
export const PUBLISH_MS = 120;

export type MountCandidate = { id: string; full: boolean };

export class CardMounts {
  private mounted: ReadonlySet<string> = new Set();
  private readonly lastWanted = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private lastPublish = -Infinity;
  private readonly next = new Set<string>();
  private urgentPublish = false;
  private readonly kept: string[] = [];

  /** The ids React should mount. A new Set object each time it changes. */
  readonly get = (): ReadonlySet<string> => this.mounted;

  /**
   * True when the last change has a card shown in full that has no node yet (it is
   * drawn as a canvas mini card until React mounts it), or dropped everything. React
   * renders such a change at once; the others only mount cards just outside the view,
   * which can wait a few frames.
   */
  readonly urgent = (): boolean => this.urgentPublish;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Feed this frame's candidates, best first (full ones first). Returns true when
   * the mounted set changed and React will render.
   */
  update(candidates: readonly MountCandidate[], count: number, now: number): boolean {
    const next = this.next;
    next.clear();
    let missingFull = false;
    // Cards shown in full first, then cards just outside the view: those already
    // mounted before new ones. More cards are near the view than fit the budget when
    // the camera looks over many cards, and their order changes as it moves; without
    // this, the hidden pre-mounted cards at the end of the list kept swapping (~10
    // mounts and unmounts a second with 1,000 test cards).
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < count && next.size < MOUNT_BUDGET; i++) {
        const { id, full } = candidates[i];
        if (pass === 0 ? !full : full || this.mounted.has(id) !== (pass === 1)) continue;
        next.add(id);
        this.lastWanted.set(id, now);
        if (full && !this.mounted.has(id)) missingFull = true;
      }
    }
    // Keep mounted cards wanted within RETAIN_MS while there is room, the most
    // recently wanted first when they do not all fit.
    const kept = this.kept;
    kept.length = 0;
    for (const id of this.mounted) {
      if (next.has(id)) continue;
      const wanted = this.lastWanted.get(id);
      if (wanted !== undefined && now - wanted < RETAIN_MS) kept.push(id);
    }
    if (next.size + kept.length > MOUNT_BUDGET) {
      kept.sort((a, b) => (this.lastWanted.get(b) ?? 0) - (this.lastWanted.get(a) ?? 0));
    }
    for (let i = 0; i < kept.length && next.size < MOUNT_BUDGET; i++) next.add(kept[i]);
    for (const [id, wanted] of this.lastWanted) {
      if (now - wanted >= RETAIN_MS && !next.has(id)) this.lastWanted.delete(id);
    }

    if (sameMembers(next, this.mounted)) return false;
    if (!missingFull && now - this.lastPublish < PUBLISH_MS) return false;
    this.mounted = new Set(next);
    this.lastPublish = now;
    this.urgentPublish = missingFull;
    if (SPACE_DEV_TOOLS) devMetrics.recordMountChange();
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Drop everything (world replaced by a different one). */
  clear(): void {
    this.lastWanted.clear();
    if (!this.mounted.size) return;
    this.mounted = new Set();
    this.urgentPublish = true;
    for (const listener of this.listeners) listener();
  }
}

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}
