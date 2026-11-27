import { playerErrorMessage, type PlayerStateDto } from "../../../../playlist-player";
import type { TabMedia } from "../../../../../types/media";
import type { MediaItem, Playlist } from "../../../../vault";
import { formatLength, trackTitle } from "../../../ui/format";

/**
 * What the playlist deck shows (ui/SpacePlaylistDeck.tsx, SPACE-58), from the player
 * state and the media of the tab it plays in. Pure, so it is tested without React.
 */

export type DeckProgress = {
  current: number;
  duration: number;
  /** 0..1 */
  ratio: number;
  /** "1:12 / 3:40" */
  label: string;
  canSeek: boolean;
};

export type DeckView = {
  playlistName: string;
  title: string;
  /** "Track 3 of 12" */
  trackLabel: string;
  /** Opening, ended or an error; null while playing or paused. */
  status: string | null;
  playing: boolean;
  progress: DeckProgress | null;
  /** The next track's title; null when unknown (shuffle) or none. */
  upNext: string | null;
  /** "In PilPod" or "In Brave". */
  where: string;
};

export function deckView(input: {
  player: PlayerStateDto;
  playlist: Playlist;
  items: ReadonlyMap<string, MediaItem>;
  /** The media of the tab the player plays in, if it is reported. */
  media: TabMedia | null | undefined;
  playing: boolean;
  where: string;
}): DeckView {
  const { player, playlist, items, media, playing, where } = input;
  const current = player.currentItemId ? items.get(player.currentItemId) : undefined;
  const title = current ? trackTitle(current) : media?.title?.trim() || "—";

  const status =
    player.status === "opening"
      ? player.target === "inApp"
        ? "Opening the player window…"
        : "Opening the player tab…"
      : player.status === "ended"
        ? "Playlist ended"
        : player.status === "error"
          ? playerErrorMessage(player.error ?? "error")
          : null;

  return {
    playlistName: playlist.name,
    title,
    trackLabel: player.totalTracks ? `Track ${player.trackNumber} of ${player.totalTracks}` : "",
    status,
    playing,
    progress: progressOf(media),
    upNext: upNextTitle(player, playlist, items),
    where,
  };
}

function progressOf(media: TabMedia | null | undefined): DeckProgress | null {
  const duration = media?.duration;
  const current = media?.currentTime;
  if (!duration || !Number.isFinite(duration) || duration <= 0 || current == null || !Number.isFinite(current)) {
    return null;
  }
  const clamped = Math.min(duration, Math.max(0, current));
  return {
    current: clamped,
    duration,
    ratio: clamped / duration,
    label: `${formatLength(clamped) ?? "0:00"} / ${formatLength(duration)}`,
    canSeek: media?.canSeek !== false,
  };
}

/** The track after the current one in playlist order; unknown under shuffle. */
function upNextTitle(player: PlayerStateDto, playlist: Playlist, items: ReadonlyMap<string, MediaItem>): string | null {
  if (player.shuffle || !player.currentItemId) return null;
  if (player.repeat === "one") {
    const item = items.get(player.currentItemId);
    return item ? trackTitle(item) : null;
  }
  const ids = playlist.itemIds;
  const index = ids.indexOf(player.currentItemId);
  if (index < 0) return null;
  let nextIndex = index + 1;
  if (nextIndex >= ids.length) {
    if (player.repeat !== "all") return null;
    nextIndex = 0;
  }
  const next = items.get(ids[nextIndex]);
  return next ? trackTitle(next) : null;
}

/** The seek target for a click at `fraction` (0..1) along the progress bar. */
export function seekTarget(progress: DeckProgress, fraction: number): number {
  return Math.min(progress.duration, Math.max(0, fraction * progress.duration));
}
