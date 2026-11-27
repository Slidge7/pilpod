/**
 * Escape in Space steps back one level per press, from the most local thing the user is
 * doing to the widest: search, then the focused card, then the selected browser or
 * district, then circling. Kept pure so the order is tested without a browser.
 */

export type EscapeState = {
  /** A search query is typed, or the search box has focus. */
  search: boolean;
  /** A card is focused (Tab stepping, search Enter, a card click). */
  focusedCard: boolean;
  /** A browser (town) or district (area) is selected. */
  selection: boolean;
  /** The camera is circling. */
  orbiting: boolean;
};

export type EscapeStep = "clear-search" | "clear-focus" | "clear-selection" | "stop-orbit";

/** The one thing the next Escape press undoes, or null when there is nothing to undo. */
export function nextEscapeStep(state: EscapeState): EscapeStep | null {
  if (state.search) return "clear-search";
  if (state.focusedCard) return "clear-focus";
  if (state.selection) return "clear-selection";
  if (state.orbiting) return "stop-orbit";
  return null;
}

export type EscapeKeyEvent = {
  key: string;
  defaultPrevented: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  /** The event target is an editable field other than Space's own search box. */
  inOtherField: boolean;
};

/**
 * Whether Space should act on this keydown. Another field (the Sky search, an inline
 * editor) or a control that already handled Escape keeps it.
 */
export function isSpaceEscape(event: EscapeKeyEvent): boolean {
  if (event.key !== "Escape") return false;
  if (event.defaultPrevented || event.inOtherField) return false;
  return !(event.ctrlKey || event.metaKey || event.altKey);
}
