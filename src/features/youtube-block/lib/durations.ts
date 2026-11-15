import type { BlockDuration } from "../types";

/**
 * The block durations offered in the UI, shortest first. Values mirror
 * `BlockDuration` in `src-tauri/src/youtube_block/rules.rs`.
 */
export const DURATIONS: ReadonlyArray<{ value: BlockDuration; short: string; label: string }> = [
  { value: "1h", short: "1h", label: "1 hour" },
  { value: "3h", short: "3h", label: "3 hours" },
  { value: "12h", short: "12h", label: "12 hours" },
  { value: "1d", short: "1 day", label: "1 day" },
  { value: "1w", short: "1 week", label: "1 week" },
  { value: "forever", short: "Forever", label: "Forever" },
];

/** Same default as Rust: a block lasts until it is lifted. */
export const DEFAULT_DURATION: BlockDuration = "forever";

/** `"for 3 hours"`, `"forever"`. */
export function durationPhrase(d: BlockDuration): string {
  if (d === "forever") return "forever";
  return `for ${DURATIONS.find((x) => x.value === d)?.label ?? d}`;
}
