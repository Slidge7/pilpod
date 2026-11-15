import { youtubeBlockApi } from "./api";
import type { BlockTarget } from "./lib/blockTarget";
import type { BlockDuration } from "./types";

/** What the block menu blocks: the video itself, or its whole channel. */
export type BlockScope = "video" | "channel";

/**
 * Block `target` (or its channel) for `duration`. Shared by every surface that
 * shows the block menu, so they all record the same thing.
 */
export async function blockFromTab(
  target: BlockTarget,
  scope: BlockScope,
  duration: BlockDuration,
  browserName?: string | null,
): Promise<void> {
  if (scope === "channel" && target.channel) {
    await youtubeBlockApi.addChannel({
      channelId: target.channel.id,
      name: target.channel.name,
      browserName,
      duration,
    });
    return;
  }
  await youtubeBlockApi.addVideo({ url: target.url, title: target.title, browserName, duration });
}
