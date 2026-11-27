import {
  Profiler,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ProfilerOnRenderCallback,
} from "react";
import "./Space.css";
import { browserDisplayLabel, isTabPlaying } from "../../../media-dashboard";
import { IconSky } from "../../../../shared/ui/icons";
import { useLiveBrowsers, useVaultData } from "../../data/SkyData";
import { useNavigation, useSectionIntent } from "../../navigation/Navigation";
import { useSectionActive } from "../../navigation/SidebarSlot";
import { useLiveOverview } from "../live/useLiveOverview";
import { usePlaylistActions } from "../playlists/usePlaylistActions";
import { useInAppPlayerTab } from "../../../playlist-player/hooks/useInAppPlayerTab";
import { devMetrics } from "./dev/devMetrics";
import { scaleFixture, scaleFixtureBrowsers } from "./dev/scaleFixture";
import { createCardReuser } from "./lib/reuseCards";
import { SpaceEngine } from "./engine/SpaceEngine";
import { createWebviewHost } from "./engine/plugins/webviewHost";
import { createPlaylistDeck } from "./engine/plugins/playlistDeck";
import { createWallDeck } from "./engine/plugins/wallDeck";
import { deckView } from "./lib/deckView";
import { SpacePlaylistDeck } from "./ui/SpacePlaylistDeck";
import { SpaceWallDeck } from "./ui/SpaceWallDeck";
import type { LiveTabCard } from "./lib/livePage";
import { useSpaceWallpapers } from "./hooks/useSpaceWallpapers";
import { buildSpaceWorld, type SpaceCard } from "./lib/layout";
import { isCardPlaying } from "./lib/playing";
import { useSpaceSettings } from "./store/useSpaceSettings";
import { SpaceDock } from "./ui/SpaceDock";
import { SpaceHud } from "./ui/SpaceHud";
import { DistrictSign, TownSign, type SignActions } from "./ui/SpaceSigns";
import { SpaceStage } from "./ui/SpaceStage";
import { SpaceCardContent, type TrackCardHandlers } from "./ui/SpaceCardContent";
import { createCardViewStore, type CardViewState } from "./store/cardView";
import { SPACE_DEV_TOOLS } from "./dev/devTools";

/**
 * PilPod Space: every browser's tabs and every playlist as islands in 3D.
 *
 * This component only wires data to the engine (engine/SpaceEngine.ts) and lays
 * out the HUD, stage and dock. The engine owns the camera, frames, input and the
 * selection; React re-renders when the data or the selection changes, never per
 * frame. Design: plans/SPACE_ENGINE.md.
 */
export default function SpaceSection() {
  const { browsers, controls } = useLiveBrowsers();
  const vault = useVaultData();
  const live = useLiveOverview();
  const playback = usePlaylistActions();
  const { player, playItem } = playback.player;
  const { navigate } = useNavigation();
  const wallState = useSpaceWallpapers(useSectionActive());

  const inAppPlayerTab = useInAppPlayerTab(player.active && player.target === "inApp");
  const playerTab =
    player.target === "inApp"
      ? (inAppPlayerTab ?? undefined)
      : browsers.find((b) => b.id === player.browserId)?.tabs.find((t) => t.tabId === player.tabId);
  const playerIsPlaying = playerTab ? isTabPlaying(playerTab) : false;
  const playingTrackKey =
    player.active && playerIsPlaying && player.playlistId && player.currentItemId
      ? `${player.playlistId}:${player.currentItemId}`
      : null;
  // The current track while the player is paused: cards rise a little for it (P4 rules).
  const pausedTrackKey =
    player.active && !playerIsPlaying && player.playlistId && player.currentItemId
      ? `${player.playlistId}:${player.currentItemId}`
      : null;

  // The dev tools can add test cards from the help panel (SPACE-28).
  const fixtureSize = useSyncExternalStore(scaleFixture.subscribe, scaleFixture.get);
  const fixture = useMemo(() => (SPACE_DEV_TOOLS ? scaleFixtureBrowsers(fixtureSize) : []), [fixtureSize]);
  const spaceBrowsers = useMemo(() => (fixture.length ? [...browsers, ...fixture] : browsers), [browsers, fixture]);

  const layout = useSpaceSettings((settings) => settings.layout);
  // Cards that did not change keep their object, so their DOM card does not re-render.
  const [reuseCards] = useState(createCardReuser);
  const liveWorld = useMemo(() => {
    const start = SPACE_DEV_TOOLS ? performance.now() : 0;
    const built = reuseCards(buildSpaceWorld(spaceBrowsers, vault.vault.playlists, vault.vault.mediaItems, layout));
    if (SPACE_DEV_TOOLS) devMetrics.recordBuild(performance.now() - start);
    return built;
  }, [reuseCards, spaceBrowsers, vault.vault.playlists, vault.vault.mediaItems, layout]);
  // Dev tools: the help panel can pause live updates, to tell their cost apart.
  const worldPaused = useSyncExternalStore(devMetrics.subscribe, devMetrics.getPauseWorld);
  const pausedWorld = useRef(liveWorld);
  if (!worldPaused) pausedWorld.current = liveWorld;
  const world = worldPaused ? pausedWorld.current : liveWorld;

  const [engine] = useState(() => new SpaceEngine());
  // Layout effects run before the stage's effect attaches the engine, so its first
  // frame already has the world.
  useLayoutEffect(() => engine.setWorld(world), [engine, world]);
  useLayoutEffect(() => engine.setPlayingTrackKey(playingTrackKey), [engine, playingTrackKey]);
  useLayoutEffect(() => engine.setPausedTrackKey(pausedTrackKey), [engine, pausedTrackKey]);
  useEffect(() => () => engine.dispose(), [engine]);
  // Space's one live webview (plans/SPACE_ENGINE.md §6.1), a plugin of the engine.
  const [liveWebview] = useState(() => createWebviewHost());
  useEffect(() => engine.addPlugin(liveWebview.plugin), [engine, liveWebview]);
  // The playing playlist's controls in its district (SPACE-58), a plugin of the engine.
  const [deck] = useState(createPlaylistDeck);
  useEffect(() => engine.addPlugin(deck.plugin), [engine, deck]);
  // The clock and the same controls on the faced wall of the 4-walls room (SPACE-103).
  const [wallDeck] = useState(createWallDeck);
  useEffect(() => engine.addPlugin(wallDeck.plugin), [engine, wallDeck]);
  const fourWalls = wallState.enabled && wallState.shape === "box";
  // "Open here" on a web tab card: the camera flies to it and its page goes live (SPACE-57).
  const openLive = useCallback(
    (card: LiveTabCard) => {
      engine.focusCard(card);
      liveWebview.open(card.id, card.tab.url);
    },
    [engine, liveWebview],
  );
  useSectionIntent("space", (intent) => engine.applyIntent(intent));
  const selection = useSyncExternalStore(engine.selection.subscribe, engine.selection.get);

  const playingCards = useMemo(
    () => world.cards.filter((card) => isCardPlaying(card, playingTrackKey)),
    [world.cards, playingTrackKey],
  );
  const playingTownIds = useMemo(() => new Set(playingCards.map((card) => card.townId)), [playingCards]);

  const play = (playlistId: string, itemId?: string) => {
    if (player.active && player.playlistId === playlistId && itemId) {
      if (player.currentItemId === itemId && playerTab && player.browserId)
        controls.toggleTab(playerTab, player.browserId);
      else void playItem(itemId);
    } else {
      void playback.play(playlistId, itemId ? { fromItemId: itemId } : {});
    }
  };
  const openPlaylist = (playlistId: string) => navigate("playlists", { playlistId });
  // Click handlers read the latest values through a ref, so `renderCard` changes only
  // when something a card shows changes, not on every browser update.
  const handlers = useRef({ play, openPlaylist, vault });
  useLayoutEffect(() => {
    handlers.current = { play, openPlaylist, vault };
  });
  const signActions = useMemo<SignActions>(
    () => ({
      selectTown: (townId) => engine.selectTown(townId),
      focusArea: (areaId) => engine.focusArea(areaId),
      playPlaylist: (playlistId) => handlers.current.play(playlistId),
      openPlaylist: (playlistId) => handlers.current.openPlaylist(playlistId),
    }),
    [engine],
  );

  const { isSaved, pendingKeys, playerTabKey, actions } = live;
  // The playlist the player is playing; the floor deck shows while it is a district in
  // Space, the wall deck whenever it plays.
  const sessionPlaylist =
    player.active && player.playlistId ? (vault.vault.playlists.find((p) => p.id === player.playlistId) ?? null) : null;
  const playlistArea = sessionPlaylist ? world.areas.find((a) => a.playlist?.id === sessionPlaylist.id) : undefined;
  const deckPlaylist = playlistArea ? sessionPlaylist : null;
  useLayoutEffect(() => deck.setPlaylist(deckPlaylist?.id ?? null), [deck, deckPlaylist?.id]);
  const mediaById = useMemo(
    () => new Map(vault.vault.mediaItems.map((item) => [item.id, item])),
    [vault.vault.mediaItems],
  );
  const playerBrowser = browsers.find((b) => b.id === player.browserId);
  const playlistView = sessionPlaylist
    ? deckView({
        player,
        playlist: sessionPlaylist,
        items: mediaById,
        media: playerTab?.media,
        playing: playerIsPlaying,
        where: player.target === "inApp" || !playerBrowser ? "In PilPod" : `In ${browserDisplayLabel(playerBrowser)}`,
      })
    : null;
  const deckState = deckPlaylist ? playlistView : null;
  // The same commands for the floor deck and the wall deck.
  const deckControls = {
    onTogglePlay: () => {
      if (playerTab && player.browserId) actions.togglePlay(playerTab, player.browserId);
    },
    onPrev: () => void playback.player.prev(),
    onNext: () => void playback.player.next(),
    onStop: () => void playback.player.stop(false),
    onSeek: (seconds: number) => {
      if (playerTab && player.browserId) controls.seekTab(playerTab, player.browserId, seconds);
    },
  };

  // A live page's "Open in <browser>": show the real tab, as the card itself does.
  const openInBrowser = (card: LiveTabCard) =>
    actions.focus(card.tab, card.browser.id, browserDisplayLabel(card.browser));
  const cardView: CardViewState = {
    isSaved,
    pendingKeys,
    playerTabKey,
    actions,
    playerActive: player.active,
    playerPlaylistId: player.playlistId ?? null,
    currentItemId: player.currentItemId ?? null,
    playerIsPlaying,
    startingPlaylist: playback.starting ?? null,
  };
  // What cards show besides their own tab or track lives in a store, so `renderCard`
  // never changes and a player change re-renders only the cards it affects.
  const [cardViewStore] = useState(() => createCardViewStore(cardView));
  useLayoutEffect(() => cardViewStore.set(cardView));
  const trackHandlers = useRef<TrackCardHandlers>({
    play: (playlistId, itemId) => handlers.current.play(playlistId, itemId),
    open: (url, normalizedUrl) => void handlers.current.vault.openEntry(url, normalizedUrl),
    remove: (playlistId, itemId) => void handlers.current.vault.removeFromPlaylist(playlistId, itemId),
    openPlaylist: (playlistId) => handlers.current.openPlaylist(playlistId),
  });
  const renderCard = useCallback(
    (card: SpaceCard) => <SpaceCardContent card={card} store={cardViewStore} handlers={trackHandlers} />,
    [cardViewStore],
  );

  return (
    <Profiler id="space" onRender={recordSpaceCommit}>
      <div className="sky-space-view">
        <SpaceHud
          engine={engine}
          world={world}
          selection={selection}
          playingCount={playingCards.length}
          onBack={() => navigate("live")}
        />

        {playback.player.lastError ? (
          <div className="sky-alert" role="alert">
            <span>{playback.player.lastError}</span>
            <button type="button" className="sky-btn" onClick={playback.player.clearError}>
              Dismiss
            </button>
          </div>
        ) : null}

        <SpaceStage
          engine={engine}
          liveWebview={liveWebview}
          onOpenLive={openLive}
          onOpenInBrowser={openInBrowser}
          browserName={liveBrowserName}
          deck={<SpacePlaylistDeck deck={deck} view={deckState} {...deckControls} />}
          wallDeck={
            fourWalls ? (
              <SpaceWallDeck
                wallDeck={wallDeck}
                view={playlistView}
                hue={playlistArea?.hue ?? null}
                {...deckControls}
              />
            ) : null
          }
          world={world}
          selectedTownId={selection.townId}
          playingTrackKey={playingTrackKey}
          wallState={wallState}
          onOpenWallpaperSettings={() => navigate("settings", { settingsPage: "wallpaper" })}
          renderCard={renderCard}
          renderTown={(town) => <TownSign town={town} actions={signActions} />}
          renderArea={(area) => (
            <DistrictSign
              area={area}
              actions={signActions}
              playDisabled={!area.cardIds.length || playback.starting === area.playlist?.id}
            />
          )}
        />

        <SpaceDock
          towns={world.towns}
          selectedTownId={selection.townId}
          playingTownIds={playingTownIds}
          orbitActive={selection.orbiting}
          totalCards={world.cards.length}
          onSelectAll={() => engine.selectAll()}
          onSelectTown={(town) => engine.selectTown(town.id)}
          onToggleOrbit={() => engine.toggleOrbit()}
        />

        {!browsers.length && !vault.vault.playlists.length ? (
          <div className="sky-space-welcome">
            <IconSky />
            <h3>Your space is ready</h3>
            <p>
              Connect a browser to bring its tabs into a floating island. Saved playlists appear in the Playlists town.
            </p>
            <button
              type="button"
              className="sky-btn"
              onClick={() => navigate("settings", { settingsPage: "browsers" })}
            >
              Connect a browser
            </button>
          </div>
        ) : null}
      </div>
    </Profiler>
  );
}

/** Dev tools: Space's React commits and their render time, for the help panel's meter. */
const recordSpaceCommit: ProfilerOnRenderCallback = (_id, _phase, actualMs) => devMetrics.recordCommit(actualMs);

const liveBrowserName = (card: LiveTabCard) => browserDisplayLabel(card.browser);
