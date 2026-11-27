import type { SpaceCard } from "./layout";

/**
 * The one rule for "is this card playing" in Space: a tab whose media reports
 * playing, or the playlist track the PilPod player is on while it plays
 * (`playingTrackKey` is `${playlistId}:${itemId}`, null when nothing plays).
 */
export function isCardPlaying(card: SpaceCard, playingTrackKey: string | null): boolean {
  if (card.kind === "tab") return card.tab.media?.playbackState === "playing";
  return playingTrackKey === `${card.playlist.id}:${card.item.id}`;
}
