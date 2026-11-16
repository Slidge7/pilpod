import type { BlockEvent, BlockEventKind, BlockRule, RuleKind } from "../types";

/**
 * Display helpers shared by both Blocked surfaces (dashboard panel and Sky
 * section). Pure, so the wording is tested once.
 */

export const RULE_KIND_LABEL: Record<RuleKind, string> = {
  video: "Video",
  channel: "Channel",
  keyword: "Keyword",
};

export const EVENT_KIND_LABEL: Record<BlockEventKind, string> = {
  blocked: "Blocked",
  unblocked: "Unblocked",
  expired: "Expired",
  skipped: "Skipped",
};

/** `"14 Nov, 18:05"` in the user's locale. */
export function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Compact remaining time: `"<1m"`, `"45m"`, `"2h 15m"`, `"3d 4h"`. */
export function remaining(untilMs: number, nowMs: number): string {
  const left = Math.max(0, untilMs - nowMs);
  if (left < MINUTE) return "<1m";
  if (left < HOUR) return `${Math.ceil(left / MINUTE)}m`;
  if (left < DAY) {
    const h = Math.floor(left / HOUR);
    const m = Math.floor((left % HOUR) / MINUTE);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(left / DAY);
  const h = Math.floor((left % DAY) / HOUR);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/** How long a rule still holds: `"Forever"` or `"2h 15m left"`. */
export function expiryLabel(rule: Pick<BlockRule, "expiresAtMs">, nowMs: number): string {
  return rule.expiresAtMs == null ? "Forever" : `${remaining(rule.expiresAtMs, nowMs)} left`;
}

/** Tooltip for the expiry: the exact end. */
export function expiryTitle(rule: Pick<BlockRule, "expiresAtMs">): string {
  return rule.expiresAtMs == null ? "Blocked until you unblock it" : `Blocked until ${when(rule.expiresAtMs)}`;
}

/** What a rule's row says under its label. */
export function ruleDetail(rule: BlockRule): string {
  switch (rule.kind) {
    case "keyword":
      return "Titles containing this";
    case "channel":
      return "Every video of this channel";
    default:
      return rule.url ?? rule.value;
  }
}

/** What a skip did, in words. */
function skipHow(e: BlockEvent): string {
  if (e.action === "close") return "closed the tab";
  if (e.action !== "escape") return "moved to the next video";
  const from = e.escapedFrom ? `channel ${e.escapedFrom}’s` : "a channel’s";
  const to = e.escapeTo === "home" ? "opened YouTube home" : "started a Mix from a video you watched";
  return `moved away from ${from} suggestions (${to})`;
}

/** The second line of a history row. */
export function eventDetail(e: BlockEvent): string {
  if (e.kind === "skipped") {
    const how = skipHow(e);
    const why =
      e.ruleKind === "channel" && e.reason
        ? // An escape already names the channel.
          e.action === "escape" && e.reason === e.escapedFrom
          ? null
          : `channel ${e.reason}`
        : e.ruleKind === "keyword" && e.reason
          ? `title has “${e.reason}”`
          : null;
    return [e.browserName, how, why].filter(Boolean).join(" · ");
  }
  const kind = RULE_KIND_LABEL[e.ruleKind] ?? RULE_KIND_LABEL.video;
  if (e.kind === "blocked") {
    return `${kind} · ${e.expiresAtMs == null ? "forever" : `until ${when(e.expiresAtMs)}`}`;
  }
  if (e.kind === "expired") return `${kind} · block ended`;
  return e.url ? `${kind} · ${e.url}` : kind;
}

/** Lower-cased search terms; every one must appear for a match. */
export function searchTerms(search: string): string[] {
  return search.toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesTerms(text: string, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const hay = text.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export const ruleSearchText = (r: BlockRule): string => `${r.label} ${r.url ?? ""} ${r.value}`;

export const eventSearchText = (e: BlockEvent): string =>
  `${e.title} ${e.url ?? ""} ${e.browserName ?? ""} ${e.reason ?? ""}`;
