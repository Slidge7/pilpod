import { invoke } from "@tauri-apps/api/core";
import type { BlockDuration, BlockRule, ClearScope, YoutubeBlockState } from "./types";

/** The YouTube-blocker command surface, typed once. */
export const youtubeBlockApi = {
  getState: () => invoke<YoutubeBlockState>("youtube_block_get_state"),

  /**
   * Block the video at `url` (any YouTube video link). Rejects with
   * `not_a_youtube_video` for anything else. Blocking something already
   * blocked updates its duration.
   */
  addVideo: (args: {
    url: string;
    title?: string | null;
    browserName?: string | null;
    duration: BlockDuration;
  }) =>
    invoke<BlockRule>("youtube_block_add_video", {
      url: args.url,
      title: args.title ?? null,
      browserName: args.browserName ?? null,
      duration: args.duration,
    }),

  /** Block every video of a channel (`UC…` id). Rejects with `invalid_channel`. */
  addChannel: (args: {
    channelId: string;
    name?: string | null;
    browserName?: string | null;
    duration: BlockDuration;
  }) =>
    invoke<BlockRule>("youtube_block_add_channel", {
      channelId: args.channelId,
      name: args.name ?? null,
      browserName: args.browserName ?? null,
      duration: args.duration,
    }),

  /**
   * Block every video whose title contains `phrase` (case-insensitive).
   * Rejects with `invalid_keyword` when it is blank or too long.
   */
  addKeyword: (args: { phrase: string; duration: BlockDuration }) =>
    invoke<BlockRule>("youtube_block_add_keyword", {
      phrase: args.phrase,
      duration: args.duration,
    }),

  /** Lift a rule by its id. Resolves `false` when it was already gone. */
  remove: (ruleId: string) => invoke<boolean>("youtube_block_remove", { ruleId }),

  clearHistory: (scope: ClearScope) => invoke<void>("youtube_block_clear_history", { scope }),
};
