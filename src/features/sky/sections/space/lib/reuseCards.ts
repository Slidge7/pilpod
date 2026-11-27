import { browserDisplayLabel } from "../../../../media-dashboard";
import { sameCardTab } from "../../../ui/tab-card/cardRules";
import type { SpaceCard, SpaceWorld } from "./layout";

/**
 * Keeps a card's object from one world to the next when nothing it shows changed.
 *
 * The browser stream arrives as fresh objects several times a second while anything
 * plays, and the world is rebuilt from it. Without this, every mounted card would
 * re-render on every update (each card is a new object), which with hundreds of cards
 * is wasted work, and in React's development build piles up a performance entry per
 * card per update until the page runs out of memory (found in P3 with 500 test cards).
 *
 * A card is reused when it is in the same place and district and shows the same tab
 * (`sameCardTab`, the rule TabCard itself renders by) in the same browser, or the same
 * playlist item.
 */
export function createCardReuser(): (next: SpaceWorld) => SpaceWorld {
  let previous = new Map<string, SpaceCard>();
  return (next) => {
    const cards = next.cards;
    const byId = new Map<string, SpaceCard>();
    for (let i = 0; i < cards.length; i++) {
      const old = previous.get(cards[i].id);
      if (old && sameCard(old, cards[i])) cards[i] = old;
      byId.set(cards[i].id, cards[i]);
    }
    previous = byId;
    return next;
  };
}

export function sameCard(a: SpaceCard, b: SpaceCard): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.areaId !== b.areaId ||
    a.townId !== b.townId ||
    a.hue !== b.hue ||
    a.x !== b.x ||
    a.y !== b.y ||
    a.z !== b.z
  ) {
    return false;
  }
  if (a.kind === "tab" && b.kind === "tab") {
    return (
      a.browser.id === b.browser.id &&
      browserDisplayLabel(a.browser) === browserDisplayLabel(b.browser) &&
      sameCardTab(a.tab, b.tab)
    );
  }
  if (a.kind === "track" && b.kind === "track") return a.item === b.item && a.playlist === b.playlist;
  return false;
}
