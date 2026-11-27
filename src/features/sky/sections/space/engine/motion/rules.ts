import type { SpaceCard } from "../../lib/layout";
import { isCardPlaying } from "../../lib/playing";
import { AT_REST, type MotionValues } from "./cardMotion";

/**
 * Card state → motion targets (P4, SPACE-37). Plain data: a new state is one entry in
 * MOTION_RULES and one line in STATE_PRECEDENCE plus its test in `cardState`.
 *
 * Heights follow the owner's order (SPACE-50): focused > playing > paused > active tab >
 * idle > dimmed. The numbers are tunable. Lift is in world units on top of the card's
 * own height (cards sit at y = 190 by default, range 120–960).
 *
 * Glow and tilt stay 0 for now: the focused card already has its reticle and accent ring
 * and playing cards their sonar and red tether; glow and tilt are for later states.
 */

export type CardState = "focused" | "dimmed" | "playing" | "paused" | "activeTab" | "idle";

export const MOTION_RULES: Readonly<Record<CardState, Readonly<MotionValues>>> = {
  focused: { lift: 120, scale: 1.06, glow: 0, tilt: 0 },
  playing: { lift: 80, scale: 1.03, glow: 0, tilt: 0 },
  paused: { lift: 45, scale: 1, glow: 0, tilt: 0 },
  activeTab: { lift: 20, scale: 1, glow: 0, tilt: 0 },
  idle: AT_REST,
  dimmed: { lift: -30, scale: 1, glow: 0, tilt: 0 },
};

/**
 * Which state wins when several apply, first first. A dimmed card (search miss, or
 * another browser selected) stays dimmed even when it plays, as the scene already treats
 * it; only focus lifts a card out of that.
 */
export const STATE_PRECEDENCE: readonly CardState[] = ["focused", "dimmed", "playing", "paused", "activeTab", "idle"];

/** What the rules look at besides the card itself. */
export type RuleContext = {
  focusedCardId: string | null;
  selectedTownId: string | null;
  /** Cards matching the search, or null with no search. */
  matching: ReadonlySet<string> | null;
  /** `${playlistId}:${itemId}` of the track playing, or null. */
  playingTrackKey: string | null;
  /** `${playlistId}:${itemId}` of the current track while paused, or null. */
  pausedTrackKey: string | null;
};

const TESTS: Readonly<Record<CardState, (card: SpaceCard, ctx: RuleContext) => boolean>> = {
  focused: (card, ctx) => card.id === ctx.focusedCardId,
  dimmed: (card, ctx) =>
    (ctx.matching !== null && !ctx.matching.has(card.id)) ||
    (ctx.selectedTownId !== null && card.townId !== ctx.selectedTownId),
  playing: (card, ctx) => isCardPlaying(card, ctx.playingTrackKey),
  paused: (card, ctx) =>
    card.kind === "tab"
      ? card.tab.media?.playbackState === "paused" && (card.tab.media.currentTime ?? 0) > 0
      : ctx.pausedTrackKey === `${card.playlist.id}:${card.item.id}`,
  activeTab: (card) => card.kind === "tab" && card.tab.active === true,
  idle: () => true,
};

export function cardState(card: SpaceCard, ctx: RuleContext): CardState {
  for (const state of STATE_PRECEDENCE) if (TESTS[state](card, ctx)) return state;
  return "idle";
}

export function motionTarget(card: SpaceCard, ctx: RuleContext): Readonly<MotionValues> {
  return MOTION_RULES[cardState(card, ctx)];
}
