/**
 * Mirrors `src-tauri/src/youtube_block/{rules,store}.rs` (serde camelCase).
 * Rust is the source of truth; keep this in sync when those DTOs change.
 */

/** What a rule targets: one video, a whole channel, or a word in titles. */
export type RuleKind = "video" | "channel" | "keyword";

/** How long a block lasts (`BlockDuration` in Rust). */
export type BlockDuration = "1h" | "3h" | "12h" | "1d" | "1w" | "forever";

export type BlockRule = {
  /** `"<kind>:<value>"` — what unblocking takes. */
  id: string;
  kind: RuleKind;
  /** Video id, channel id, or the normalized keyword. */
  value: string;
  /** Video title, channel name, or the keyword as typed. */
  label: string;
  /** Video or channel page; absent for keywords. */
  url?: string;
  blockedAtMs: number;
  /** Absent = blocked until unblocked. */
  expiresAtMs?: number;
};

/**
 * `blocked`/`unblocked`: the user's own actions. `expired`: a timed block ran
 * out. `skipped`: done automatically.
 */
export type BlockEventKind = "blocked" | "unblocked" | "expired" | "skipped";

/** What a skip did (`SkipKind` in Rust). */
export type SkipAction = "next" | "close" | "escape";

/** Where an `escape` sent the tab (`EscapeTo` in Rust). */
export type EscapeTo = "mix" | "home";

export type BlockEvent = {
  id: number;
  kind: BlockEventKind;
  /** The rule involved — for `skipped`, the rule that matched. */
  ruleKind: RuleKind;
  /** `skipped`: the video's title. Otherwise the rule's label. */
  title: string;
  url?: string;
  atMs: number;
  videoId?: string;
  browserName?: string;
  /**
   * Only on `skipped`: moved to the next video, closed the tab, or — when the
   * same channel kept coming back — moved the tab to another suggestion chain.
   */
  action?: SkipAction;
  /** Only on `skipped` by a channel/keyword rule: that rule's label. */
  reason?: string;
  /** Only on `blocked`: when the block ends (absent = forever). */
  expiresAtMs?: number;
  /** Only on an `escape` skip: the channel the tab was moved away from. */
  escapedFrom?: string;
  /** Only on an `escape` skip: a Mix of a video the user watched, or YouTube home. */
  escapeTo?: EscapeTo;
};

export type YoutubeBlockState = {
  /** Active rules, newest first. */
  rules: BlockRule[];
  /** Newest event first. */
  history: BlockEvent[];
};

export type ClearScope = "mine" | "skipped" | "all";

export const EVT_YOUTUBE_BLOCK_CHANGED = "youtube-block://changed";
export const ERR_NOT_A_VIDEO = "not_a_youtube_video";
export const ERR_INVALID_CHANNEL = "invalid_channel";
export const ERR_INVALID_KEYWORD = "invalid_keyword";
