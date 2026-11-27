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
import { listen } from "@tauri-apps/api/event";
import "./Space.css";
import { browserDisplayLabel, isTabPlaying } from "../../../media-dashboard";
import { IconSky } from "../../../../shared/ui/icons";
import { openSkySection } from "../../api";
import { useLiveBrowsers, useVaultData } from "../../data/SkyData";
import type { TabCardActions } from "../../ui/tab-card";
import { usePlaylistActions } from "../playlists/usePlaylistActions";
import { useInAppPlaying } from "../../../playlist-player/hooks/useInAppPlayerTab";
import { SPACE_INTENT_EVENT, takePendingSpaceIntent } from "./api";
import type { SpaceIntent } from "./store/selection";
import { devMetrics } from "./dev/devMetrics";
import { scaleFixture, scaleFixtureBrowsers } from "./dev/scaleFixture";
import { createWorldCache } from "./lib/reuseCards";
import { SpaceEngine } from "./engine/SpaceEngine";
import { createWebviewHost } from "./engine/plugins/webviewHost";
import { createPlaylistDeck } from "./engine/plugins/playlistDeck";
import { createWallDeck } from "./engine/plugins/wallDeck";
import { browserLabelOrNull, SpaceLiveFloorDeck, SpaceLiveWallDeck } from "./ui/SpaceLiveDecks";
import type { LiveTabCard } from "./lib/livePage";
import { useSpaceWallpapers } from "./hooks/useSpaceWallpapers";
import type { SpaceCard } from "./lib/layout";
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
  const playback = usePlaylistActions();
  const { player, playItem } = playback.player;
  const wallState = useSpaceWallpapers(true);

  const inAppIsPlaying = useInAppPlaying(player.active && player.target === "inApp");
  const browserPlayerTab =
    player.target === "inApp"
      ? undefined
      : browsers.find((b) => b.id === player.browserId)?.tabs.find((t) => t.tabId === player.tabId);
  const playerIsPlaying =
    player.target === "inApp" ? inAppIsPlaying : browserPlayerTab ? isTabPlaying(browserPlayerTab) : false;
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
  // Skip `buildSpaceWorld` on progress-only ticks and reuse unchanged card objects (SPACE-107).
  const [buildCachedWorld] = useState(() => createWorldCache());
  const liveWorld = useMemo(() => {
    const start = SPACE_DEV_TOOLS ? performance.now() : 0;
    const { world: built, rebuilt } = buildCachedWorld(
      spaceBrowsers,
      vault.vault.playlists,
      vault.vault.mediaItems,
      layout,
    );
    if (SPACE_DEV_TOOLS && rebuilt) devMetrics.recordBuild(performance.now() - start);
    return built;
  }, [buildCachedWorld, spaceBrowsers, vault.vault.playlists, vault.vault.mediaItems, layout]);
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
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    void takePendingSpaceIntent()
      .then((intent) => {
        if (alive && intent) engine.applyIntent(intent as SpaceIntent);
      })
      .catch(() => {});
    void listen<SpaceIntent>(SPACE_INTENT_EVENT, (event) => {
      if (alive && event.payload) engine.applyIntent(event.payload);
    })
      .then((stop) => {
        if (!alive) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [engine]);
  const selection = useSyncExternalStore(engine.selection.subscribe, engine.selection.get);

  const playingCards = useMemo(
    () => world.cards.filter((card) => isCardPlaying(card, playingTrackKey)),
    [world.cards, playingTrackKey],
  );
  const playingTownIds = useMemo(() => new Set(playingCards.map((card) => card.townId)), [playingCards]);

  const play = (playlistId: string, itemId?: string) => {
    if (player.active && player.playlistId === playlistId && itemId) {
      if (player.currentItemId === itemId && player.browserId) {
        const targetTab =
          player.target === "inApp"
            ? {
                tabId: player.tabId ?? 1,
                windowId: 1,
                url: "",
                title: "",
                media: { playbackState: playerIsPlaying ? ("playing" as const) : ("paused" as const) },
              }
            : browserPlayerTab;
        if (targetTab) {
          controls.toggleTab(targetTab, player.browserId);
          return;
        }
      }
      void playItem(itemId);
    } else {
      void playback.play(playlistId, itemId ? { fromItemId: itemId } : {});
    }
  };
  const openPlaylist = (playlistId: string) => void openSkySection("playlists", { playlistId });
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

  const { focusTab, toggleTab, setTabMuted, closeTab, pendingKeys } = controls;
  const { isSaved } = vault;
  const playerTabKey =
    player.active && player.browserId && player.tabId != null
      ? `${player.browserId}:${player.tabId}`
      : null;
  const actions = useMemo<TabCardActions>(
    () => ({
      focus: (tab, browserId, browserName) => void focusTab(tab, browserId, browserName),
      togglePlay: toggleTab,
      setMuted: setTabMuted,
      close: (tab, browserId) => void closeTab(tab, browserId),
    }),
    [focusTab, toggleTab, setTabMuted, closeTab],
  );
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
  const playerBrowserLabel = browserLabelOrNull(browsers.find((b) => b.id === player.browserId));
  const sharedDeckProps = {
    player: playback.player,
    sessionPlaylist,
    mediaById,
    browserPlayerTab,
    playerBrowserLabel,
    controls,
    actions,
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
          onBack={() => void openSkySection("live")}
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
          deck={<SpaceLiveFloorDeck deck={deck} visible={Boolean(deckPlaylist)} {...sharedDeckProps} />}
          wallDeck={
            fourWalls ? (
              <SpaceLiveWallDeck wallDeck={wallDeck} hue={playlistArea?.hue ?? null} {...sharedDeckProps} />
            ) : null
          }
          world={world}
          selectedTownId={selection.townId}
          playingTrackKey={playingTrackKey}
          wallState={wallState}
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
              onClick={() => void openSkySection("settings", { settingsPage: "browsers" })}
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
