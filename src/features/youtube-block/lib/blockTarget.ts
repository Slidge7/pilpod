import type { BrowserTab } from "../../../types/media";
import { youtubeVideoId } from "./videoId";

/** What the block menu can offer for one tab. */
export type BlockTarget = {
  url: string;
  videoId: string;
  /** The video's title (media title, else the tab title). */
  title: string;
  /** Present only when the companion reported the channel of THIS video. */
  channel: { id: string; name: string } | null;
};

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

/**
 * The blockable things of a tab, or `null` when it is not a YouTube video.
 *
 * The channel is trusted only when the companion's metadata is tagged with the
 * same video as the URL — during YouTube's in-page navigation the URL changes
 * first, and offering the previous video's channel would block the wrong one.
 * Mirrors `subject_of` in `src-tauri/src/youtube_block/mod.rs`.
 */
export function blockTargetOf(tab: Pick<BrowserTab, "url" | "title" | "media">): BlockTarget | null {
  const videoId = youtubeVideoId(tab.url);
  if (!videoId) return null;
  const media = tab.media?.videoId === videoId ? tab.media : null;
  const channelId = media?.channelId?.trim() ?? "";
  return {
    url: tab.url,
    videoId,
    title: tab.media?.title?.trim() || tab.title,
    channel: CHANNEL_ID.test(channelId)
      ? { id: channelId, name: media?.channelName?.trim() || "this channel" }
      : null,
  };
}
