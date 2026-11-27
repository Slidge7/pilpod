import { memo } from "react";
import type { BrowserTab } from "../../../../../types/media";
import { browserDisplayLabel, isTabPlaying, type BrowserControls } from "../../../../media-dashboard";
import type { PlaylistPlayerApi } from "../../../../playlist-player";
import { useInAppPlayerTab } from "../../../../playlist-player/hooks/useInAppPlayerTab";
import type { MediaItem, Playlist } from "../../../../vault";
import type { TabCardActions } from "../../../ui/tab-card";
import type { PlaylistDeck } from "../engine/plugins/playlistDeck";
import type { WallDeck } from "../engine/plugins/wallDeck";
import { deckView } from "../lib/deckView";
import { SpacePlaylistDeck } from "./SpacePlaylistDeck";
import { SpaceWallDeck } from "./SpaceWallDeck";

type CommonProps = {
  player: PlaylistPlayerApi;
  sessionPlaylist: Playlist | null;
  mediaById: ReadonlyMap<string, MediaItem>;
  browserPlayerTab: BrowserTab | undefined;
  playerBrowserLabel: string | null;
  controls: BrowserControls;
  actions: TabCardActions;
};

/**
 * Isolated leaf subscription for live deck progress (`inapp://media` ticks at 4 Hz).
 * Keeping `useInAppPlayerTab` here ensures `SpaceSection` and `SpaceStage` never
 * re-render on playback position updates.
 */
function useResolvedDeckView(props: CommonProps) {
  const { player, sessionPlaylist, mediaById, browserPlayerTab, playerBrowserLabel, controls, actions } = props;
  const state = player.player;
  const inAppTab = useInAppPlayerTab(state.active && state.target === "inApp");
  const playerTab = state.target === "inApp" ? (inAppTab ?? undefined) : browserPlayerTab;
  const playing = playerTab ? isTabPlaying(playerTab) : false;

  const view = sessionPlaylist
    ? deckView({
        player: state,
        playlist: sessionPlaylist,
        items: mediaById,
        media: playerTab?.media,
        playing,
        where: state.target === "inApp" || !playerBrowserLabel ? "In PilPod" : `In ${playerBrowserLabel}`,
      })
    : null;

  const handlers = {
    onTogglePlay: () => {
      if (playerTab && state.browserId) actions.togglePlay(playerTab, state.browserId);
    },
    onPrev: () => void player.prev(),
    onNext: () => void player.next(),
    onStop: () => void player.stop(false),
    onSeek: (seconds: number) => {
      if (playerTab && state.browserId) controls.seekTab(playerTab, state.browserId, seconds);
    },
  };

  return { view, handlers };
}

export const SpaceLiveFloorDeck = memo(function SpaceLiveFloorDeck(
  props: CommonProps & { deck: PlaylistDeck; visible: boolean },
) {
  const { deck, visible, ...common } = props;
  const { view, handlers } = useResolvedDeckView(common);
  return <SpacePlaylistDeck deck={deck} view={visible ? view : null} {...handlers} />;
});

export const SpaceLiveWallDeck = memo(function SpaceLiveWallDeck(
  props: CommonProps & { wallDeck: WallDeck; hue: number | null },
) {
  const { wallDeck, hue, ...common } = props;
  const { view, handlers } = useResolvedDeckView(common);
  return <SpaceWallDeck wallDeck={wallDeck} view={view} hue={hue} {...handlers} />;
});

export function browserLabelOrNull(browser: Parameters<typeof browserDisplayLabel>[0] | undefined): string | null {
  return browser ? browserDisplayLabel(browser) : null;
}
