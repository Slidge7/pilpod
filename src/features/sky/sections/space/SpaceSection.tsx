import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import "./Space.css";
import "../live/components/TabCard.css";
import { browserDisplayLabel, isTabPlaying, resolveBrowserStatus, tabRowKey } from "../../../media-dashboard";
import {
  IconChevronRight,
  IconGlobe,
  IconMusicNote,
  IconPlay,
  IconSky,
  IconX,
} from "../../../../shared/ui/icons";
import { useLiveBrowsers, useVaultData } from "../../data/SkyData";
import { useNavigation, useSectionIntent } from "../../navigation/Navigation";
import { useSectionActive } from "../../navigation/SidebarSlot";
import { BrowserIcon, StatusBadge } from "../../ui/StatusBadge";
import { TabCard } from "../live/components/TabCard";
import { useLiveOverview } from "../live/useLiveOverview";
import { usePlaylistActions } from "../playlists/usePlaylistActions";
import { SpaceCanvas, type SpaceHandle } from "./components/SpaceCanvas";
import { SpaceDock } from "./components/SpaceDock";
import { SpaceTrackCard } from "./components/SpaceTrackCard";
import { useSpaceWallpapers } from "./hooks/useSpaceWallpapers";
import {
  AERIAL_SPEEDS,
  AERIAL_VIEW_PRESETS,
  type AerialSpeedId,
  type AerialViewOptions,
  type AerialViewPresetId,
} from "./lib/camera";
import {
  buildSpaceWorld,
  matchesCard,
  rectBounds,
  type CardPositions,
  type SpaceCard,
  type SpaceTown,
} from "./lib/layout";

const POSITION_KEY = "pilpod-space-layout:v1";
const AERIAL_PRESET_KEY = "pilpod-space-aerial-preset:v1";
const AERIAL_SPEED_KEY = "pilpod-space-aerial-speed:v1";
const AERIAL_REVERSE_KEY = "pilpod-space-aerial-reverse:v1";

function readAerialPreset(): AerialViewPresetId {
  try {
    const raw = localStorage.getItem(AERIAL_PRESET_KEY);
    if (raw && AERIAL_VIEW_PRESETS.some((p) => p.id === raw)) return raw as AerialViewPresetId;
  } catch {
    /* optional persistence */
  }
  return "aerial";
}

function readAerialSpeed(): AerialSpeedId {
  try {
    const raw = localStorage.getItem(AERIAL_SPEED_KEY);
    if (raw && AERIAL_SPEEDS.some((s) => s.id === raw)) return raw as AerialSpeedId;
  } catch {
    /* optional persistence */
  }
  return "normal";
}

function readAerialReverse(): boolean {
  try {
    return localStorage.getItem(AERIAL_REVERSE_KEY) === "1";
  } catch {
    return false;
  }
}

function readPositions(): CardPositions {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(POSITION_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, p]) => p && typeof p === "object" && Number.isFinite(p.x) && Number.isFinite(p.z))
        .map(([k, p]) => [
          k,
          Number.isFinite((p as { y?: unknown }).y)
            ? { x: (p as { x: number }).x, y: (p as { y: number }).y, z: (p as { z: number }).z }
            : { x: (p as { x: number }).x, z: (p as { z: number }).z },
        ]),
    );
  } catch {
    return {};
  }
}

export default function SpaceSection() {
  const { browsers, controls } = useLiveBrowsers();
  const vault = useVaultData();
  const live = useLiveOverview();
  const playback = usePlaylistActions();
  const { player, playItem } = playback.player;
  const playerTab = browsers
    .find((browser) => browser.id === player.browserId)
    ?.tabs.find((tab) => tab.tabId === player.tabId);
  const playerIsPlaying = playerTab ? isTabPlaying(playerTab) : false;
  const playingTrackKey =
    player.active && playerIsPlaying && player.playlistId && player.currentItemId
      ? `${player.playlistId}:${player.currentItemId}`
      : null;

  const { navigate } = useNavigation();
  const sectionActive = useSectionActive();
  const wallState = useSpaceWallpapers(sectionActive);
  const scene = useRef<SpaceHandle>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  const [positions, setPositions] = useState<CardPositions>(readPositions);
  const [selectedTownId, setSelectedTownId] = useState<string | null>(null);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [focusedCardId, setFocusedCardId] = useState<string | null>(null);
  const [orbitActive, setOrbitActive] = useState(false);
  const [aerialPreset, setAerialPreset] = useState<AerialViewPresetId>(readAerialPreset);
  const [aerialSpeed, setAerialSpeed] = useState<AerialSpeedId>(readAerialSpeed);
  const [aerialReverse, setAerialReverse] = useState<boolean>(readAerialReverse);
  const [query, setQuery] = useState("");

  const world = useMemo(
    () => buildSpaceWorld(browsers, vault.vault.playlists, vault.vault.mediaItems, positions),
    [browsers, vault.vault.playlists, vault.vault.mediaItems, positions],
  );

  // If the currently filtered browser disappears, smoothly fall back to All Space.
  useEffect(() => {
    if (selectedTownId && !world.towns.some((t) => t.id === selectedTownId)) {
      setSelectedTownId(null);
      setSelectedAreaId(null);
      scene.current?.frame(world.bounds);
    }
  }, [selectedTownId, world.towns, world.bounds]);

  useEffect(() => {
    if (selectedAreaId && !world.areas.some((a) => a.id === selectedAreaId)) {
      setSelectedAreaId(null);
    }
  }, [selectedAreaId, world.areas]);

  // Quick "/" shortcut focuses search; "Escape" anywhere unselects browser & clears search cleanly.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (selectedTownId || selectedAreaId || focusedCardId || query || orbitActive) {
          e.preventDefault();
          setSelectedTownId(null);
          setSelectedAreaId(null);
          setFocusedCardId(null);
          setQuery("");
          scene.current?.stopOrbit();
        }
        return;
      }
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement)?.closest("input,textarea,select,[contenteditable=true]")) return;
      e.preventDefault();
      searchInput.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedTownId, selectedAreaId, focusedCardId, query, orbitActive]);

  const matching = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return null;
    return new Set(world.cards.filter((card) => matchesCard(card, trimmed)).map((card) => card.id));
  }, [world.cards, query]);

  const playingCards = useMemo(
    () =>
      world.cards.filter((card) =>
        card.kind === "tab"
          ? card.tab.media?.playbackState === "playing"
          : playingTrackKey === `${card.playlist.id}:${card.item.id}`,
      ),
    [world.cards, playingTrackKey],
  );

  const playingTownIds = useMemo(() => new Set(playingCards.map((c) => c.townId)), [playingCards]);

  const activeTown = useMemo(
    () => (selectedTownId ? world.towns.find((t) => t.id === selectedTownId) ?? null : null),
    [selectedTownId, world.towns],
  );

  const activeArea = useMemo(
    () => (selectedAreaId ? world.areas.find((a) => a.id === selectedAreaId) ?? null : null),
    [selectedAreaId, world.areas],
  );

  const activeBounds = useMemo(
    () => (activeArea ? rectBounds(activeArea) : activeTown ? rectBounds(activeTown) : world.bounds),
    [activeArea, activeTown, world.bounds],
  );

  const buildAerialOptions = useCallback(
    (
      overrides: {
        preset?: AerialViewPresetId;
        speed?: AerialSpeedId;
        reverse?: boolean;
        circling?: boolean;
      } = {},
    ): AerialViewOptions => {
      const presetId = overrides.preset ?? aerialPreset;
      const speedId = overrides.speed ?? aerialSpeed;
      const rev = overrides.reverse ?? aerialReverse;
      const presetDef =
        AERIAL_VIEW_PRESETS.find((p) => p.id === presetId) ?? AERIAL_VIEW_PRESETS[2];
      const speedDef = AERIAL_SPEEDS.find((s) => s.id === speedId) ?? AERIAL_SPEEDS[1];
      return {
        pitch: presetDef.pitch,
        zoom: presetDef.zoom,
        speed: speedDef.radPerSec * (rev ? -1 : 1),
        circling: overrides.circling,
      };
    },
    [aerialPreset, aerialSpeed, aerialReverse],
  );

  const navigableCards = useMemo(() => {
    let list = selectedTownId ? world.cards.filter((c) => c.townId === selectedTownId) : world.cards;
    if (matching) list = list.filter((c) => matching.has(c.id));
    return list;
  }, [world.cards, selectedTownId, matching]);

  const selectAll = useCallback(() => {
    setSelectedTownId(null);
    setSelectedAreaId(null);
    setFocusedCardId(null);
    setQuery("");
    scene.current?.frame(world.bounds);
  }, [world.bounds]);

  const clearSelection = useCallback(() => {
    setSelectedTownId(null);
    setSelectedAreaId(null);
    setFocusedCardId(null);
  }, []);

  const selectTownAndOrbit = useCallback(
    (town: SpaceTown) => {
      setFocusedCardId(null);
      if (selectedTownId === town.id && !selectedAreaId) {
        // Clicking the already-selected browser ALWAYS unselects it cleanly!
        setSelectedTownId(null);
        setSelectedAreaId(null);
        scene.current?.stopOrbit();
        scene.current?.frame(world.bounds);
        return;
      }
      setSelectedTownId(town.id);
      setSelectedAreaId(null);
      scene.current?.aerialOrbit(rectBounds(town), buildAerialOptions({ circling: true }));
    },
    [selectedTownId, selectedAreaId, world.bounds, buildAerialOptions],
  );

  const focusArea = useCallback(
    (id: string) => {
      const town = world.towns.find((t) => t.id === id);
      if (town) {
        setSelectedTownId(town.id);
        setSelectedAreaId(null);
        setFocusedCardId(null);
        scene.current?.aerialOrbit(rectBounds(town), buildAerialOptions({ circling: true }));
        return;
      }
      const area = world.areas.find((a) => a.id === id);
      if (area) {
        setSelectedTownId(area.townId);
        setSelectedAreaId(area.id);
        setFocusedCardId(null);
        scene.current?.aerialOrbit(rectBounds(area), buildAerialOptions({ circling: true }));
      }
    },
    [world.towns, world.areas, buildAerialOptions],
  );

  const chooseAerialPreset = useCallback(
    (preset: AerialViewPresetId) => {
      setAerialPreset(preset);
      try {
        localStorage.setItem(AERIAL_PRESET_KEY, preset);
      } catch {
        /* optional */
      }
      scene.current?.applyAerialView(
        activeBounds,
        buildAerialOptions({ preset, circling: orbitActive }),
      );
    },
    [activeBounds, orbitActive, buildAerialOptions],
  );

  const chooseAerialSpeed = useCallback(
    (speed: AerialSpeedId) => {
      setAerialSpeed(speed);
      try {
        localStorage.setItem(AERIAL_SPEED_KEY, speed);
      } catch {
        /* optional */
      }
      scene.current?.applyAerialView(activeBounds, buildAerialOptions({ speed, circling: true }));
    },
    [activeBounds, buildAerialOptions],
  );

  const toggleAerialReverse = useCallback(() => {
    const next = !aerialReverse;
    setAerialReverse(next);
    try {
      localStorage.setItem(AERIAL_REVERSE_KEY, next ? "1" : "0");
    } catch {
      /* optional */
    }
    scene.current?.applyAerialView(activeBounds, buildAerialOptions({ reverse: next, circling: true }));
  }, [aerialReverse, activeBounds, buildAerialOptions]);

  const stepCard = useCallback(
    (dir: 1 | -1) => {
      if (!navigableCards.length) return;
      const currentIdx = focusedCardId ? navigableCards.findIndex((c) => c.id === focusedCardId) : -1;
      const nextIdx =
        currentIdx < 0
          ? dir > 0
            ? 0
            : navigableCards.length - 1
          : (currentIdx + dir + navigableCards.length) % navigableCards.length;
      const card = navigableCards[nextIdx];
      setFocusedCardId(card.id);
      scene.current?.focusCard(card);
    },
    [navigableCards, focusedCardId],
  );

  const selectBrowserHotkey = useCallback(
    (index: number) => {
      const browserTowns = world.towns.filter((t) => Boolean(t.browser));
      const target = browserTowns[index];
      if (!target) return;
      setSelectedTownId(target.id);
      setSelectedAreaId(null);
      setFocusedCardId(null);
      scene.current?.aerialOrbit(rectBounds(target), buildAerialOptions({ circling: true }));
    },
    [world.towns, buildAerialOptions],
  );

  const toggleOrbit = useCallback(() => {
    scene.current?.toggleOrbit(activeBounds, buildAerialOptions({ circling: true }));
  }, [activeBounds, buildAerialOptions]);

  const jumpToNowPlaying = useCallback(() => {
    const first = playingCards[0];
    if (!first) return;
    setSelectedTownId(first.townId);
    setFocusedCardId(first.id);
    scene.current?.focusCard(first);
  }, [playingCards]);

  useSectionIntent("space", (intent) => {
    if (intent.search?.trim()) {
      setQuery(intent.search.trim());
      const card = world.cards.find((candidate) => matchesCard(candidate, intent.search!));
      if (card) {
        setSelectedTownId(card.townId);
        setFocusedCardId(card.id);
        scene.current?.focusCard(card);
      }
    }
    if (intent.browserId) focusArea(`browser:${intent.browserId}`);
    if (intent.playlistId) focusArea(`playlist:${intent.playlistId}`);
  });

  const move = useCallback((card: SpaceCard, x: number, z: number, y?: number) => {
    setPositions((old) => {
      const prevY = old[card.id]?.y;
      const resolvedY = y !== undefined ? y : prevY;
      const entry = resolvedY !== undefined ? { x, y: resolvedY, z } : { x, z };
      const next = { ...old, [card.id]: entry };
      try {
        localStorage.setItem(POSITION_KEY, JSON.stringify(next));
      } catch {
        /* position persistence is optional */
      }
      return next;
    });
  }, []);

  const play = (playlistId: string, itemId?: string) => {
    if (player.active && player.playlistId === playlistId && itemId) {
      if (player.currentItemId === itemId && playerTab && player.browserId) {
        controls.toggleTab(playerTab, player.browserId);
      } else {
        void playItem(itemId);
      }
    } else {
      void playback.play(playlistId, itemId ? { fromItemId: itemId } : {});
    }
  };

  const openPlaylist = (playlistId: string) => navigate("playlists", { playlistId });

  const focusedIdx = focusedCardId ? navigableCards.findIndex((c) => c.id === focusedCardId) : -1;

  return (
    <div className="sky-space-view">
      {/* Top-Left Game Telemetry Bar + Selected Area Aerial View Options */}
      <div className="sky-space-hud-left" data-space-ui>
        <div className="sky-space-hud-row">
          <button type="button" className="sky-btn sky-space-back" onClick={() => navigate("live")}>
            <IconGlobe />
            Sky view
          </button>

          <div
            className="sky-space-telemetry"
            style={activeTown ? ({ "--space-hue": activeTown.hue } as CSSProperties) : undefined}
          >
            <span className="sky-space-telemetry__sector">
              <strong>
                {activeArea
                  ? `${activeTown ? `${activeTown.label} · ` : ""}${activeArea.label}`
                  : activeTown
                    ? activeTown.label
                    : "All Space"}
              </strong>
              <small>
                {activeArea
                  ? `${activeArea.cardIds.length} ${activeArea.playlist ? "tracks" : "tabs"}`
                  : activeTown
                    ? `${activeTown.count} ${activeTown.browser ? "tabs" : "tracks"} · ${activeTown.areaIds.length} ${activeTown.browser ? "windows" : "playlists"}`
                    : `${world.towns.filter((t) => t.browser).length} browsers · ${world.cards.length} items`}
              </small>
            </span>
            {orbitActive ? (
              <button
                type="button"
                className="sky-space-orbit-badge"
                onClick={toggleOrbit}
                title="Click or press Space to pause circling"
              >
                <span className="sky-space-orbit-badge__dot" aria-hidden="true" />
                Circling
              </button>
            ) : null}
            {activeTown || activeArea ? (
              <button
                type="button"
                className="sky-space-telemetry__clear"
                onClick={selectAll}
                title="Unselect area and show all (Esc or 0)"
                aria-label="Unselect area"
              >
                <span>Unselect</span>
                <IconX />
              </button>
            ) : null}
          </div>

          {playingCards.length > 0 ? (
            <button
              type="button"
              className="sky-space-now-playing"
              onClick={jumpToNowPlaying}
              title="Fly to currently playing tab"
            >
              <span className="sky-space-now-playing__pulse" aria-hidden="true" />
              <span>
                {playingCards.length === 1 ? "Now Playing" : `${playingCards.length} Playing`}
              </span>
            </button>
          ) : null}
        </div>

        {activeTown || activeArea || orbitActive ? (
          <div
            className="sky-space-aerial-bar"
            role="toolbar"
            aria-label="Aerial view options for selected area"
            style={activeTown ? ({ "--space-hue": activeTown.hue } as CSSProperties) : undefined}
          >
            <div className="sky-space-aerial-bar__group" role="group" aria-label="Camera angle presets">
              {AERIAL_VIEW_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`sky-space-aerial-chip${aerialPreset === preset.id ? " is-active" : ""}`}
                  onClick={() => chooseAerialPreset(preset.id)}
                  title={preset.title}
                  aria-pressed={aerialPreset === preset.id}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <span className="sky-space-aerial-bar__sep" aria-hidden="true" />
            <div className="sky-space-aerial-bar__group" role="group" aria-label="Circling controls">
              <button
                type="button"
                className={`sky-space-aerial-chip${orbitActive ? " is-active" : ""}`}
                onClick={toggleOrbit}
                title={orbitActive ? "Pause circling (Space)" : "Start circling (Space)"}
                aria-pressed={orbitActive}
              >
                {orbitActive ? "● Circling" : "○ Still"}
              </button>
              {AERIAL_SPEEDS.map((spd) => (
                <button
                  key={spd.id}
                  type="button"
                  className={`sky-space-aerial-chip${orbitActive && aerialSpeed === spd.id ? " is-active" : ""}`}
                  onClick={() => chooseAerialSpeed(spd.id)}
                  title={`${spd.label} circling speed`}
                  aria-pressed={orbitActive && aerialSpeed === spd.id}
                >
                  {spd.label}
                </button>
              ))}
              <button
                type="button"
                className={`sky-space-aerial-chip${aerialReverse ? " is-active" : ""}`}
                onClick={toggleAerialReverse}
                title={aerialReverse ? "Circling counter-clockwise (click to reverse)" : "Circling clockwise (click to reverse)"}
                aria-label="Reverse circling direction"
                aria-pressed={aerialReverse}
              >
                {aerialReverse ? "↺" : "↻"}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Top-Right Quick Search & Tab-to-Tab Stepper */}
      <div className="sky-space-hud-right" data-space-ui>
        <div className="sky-space-search">
          <input
            ref={searchInput}
            type="search"
            className="sky-space-search__input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && navigableCards.length > 0) {
                e.preventDefault();
                const first = navigableCards[0];
                setFocusedCardId(first.id);
                scene.current?.focusCard(first);
              } else if (e.key === "Escape") {
                setQuery("");
                e.currentTarget.blur();
              }
            }}
            placeholder="Find tab in space… (/)"
            aria-label="Search tabs in PilPod Space"
          />
          {matching ? (
            <span className="sky-space-search__hits" aria-live="polite">
              {matching.size}
            </span>
          ) : null}
          {query ? (
            <button
              type="button"
              className="sky-space-search__clear"
              onClick={() => setQuery("")}
              aria-label="Clear search"
            >
              <IconX />
            </button>
          ) : null}
        </div>

        {navigableCards.length > 0 ? (
          <div className="sky-space-stepper" role="group" aria-label="Glide between tabs">
            <button
              type="button"
              className="sky-btn sky-space-stepper__btn"
              onClick={() => stepCard(-1)}
              title="Previous tab (Shift+Tab)"
              aria-label="Fly to previous tab"
            >
              <IconChevronRight className="sky-space-stepper__prev" />
            </button>
            <span className="sky-space-stepper__label">
              {focusedIdx >= 0 ? `${focusedIdx + 1} / ${navigableCards.length}` : `${navigableCards.length} tabs`}
            </span>
            <button
              type="button"
              className="sky-btn sky-space-stepper__btn"
              onClick={() => stepCard(1)}
              title="Next tab (Tab)"
              aria-label="Fly to next tab"
            >
              <IconChevronRight />
            </button>
          </div>
        ) : null}
      </div>

      {playback.player.lastError ? (
        <div className="sky-alert" role="alert">
          <span>{playback.player.lastError}</span>
          <button type="button" className="sky-btn" onClick={playback.player.clearError}>
            Dismiss
          </button>
        </div>
      ) : null}

      <SpaceCanvas
        ref={scene}
        world={world}
        selectedTownId={selectedTownId}
        focusedCardId={focusedCardId}
        matching={matching}
        playingTrackKey={playingTrackKey}
        wallState={wallState}
        onOpenWallpaperSettings={() => navigate("settings", { settingsPage: "wallpaper" })}
        onOrbitChange={setOrbitActive}
        onSelectTownFromMap={selectTownAndOrbit}
        onClearSelection={clearSelection}
        onFocusCard={setFocusedCardId}
        onStepCard={stepCard}
        onSelectHotkey={selectBrowserHotkey}
        onResetAll={selectAll}
        onMoveCard={move}
        renderTown={(town) => (
          <div className="sky-space-sign" style={{ "--space-hue": town.hue } as CSSProperties}>
            <button
              type="button"
              className="sky-space-sign__focus"
              onClick={() => selectTownAndOrbit(town)}
              title={`Aerial orbit ${town.label}`}
            >
              {town.browser ? <BrowserIcon iconUrl={town.browser.iconUrl ?? null} label={town.label} /> : <IconMusicNote />}
              <span>
                <strong>{town.label}</strong>
                <small>
                  {town.count} {town.browser ? "tabs" : "tracks"} · {town.areaIds.length}{" "}
                  {town.browser ? "windows" : "districts"}
                </small>
              </span>
            </button>
            {town.browser ? (
              <StatusBadge status={resolveBrowserStatus(town.browser)} />
            ) : (
              <span className="sky-space-town-kind">Town</span>
            )}
          </div>
        )}
        renderArea={(area) => (
          <div className="sky-space-district" style={{ "--space-hue": area.hue } as CSSProperties}>
            <button type="button" className="sky-space-district__name" onClick={() => focusArea(area.id)}>
              {area.playlist?.emoji ? `${area.playlist.emoji} ` : ""}
              {area.label}
              <small>
                {area.cardIds.length} {area.playlist ? "tracks" : "tabs"}
              </small>
            </button>
            {area.playlist ? (
              <>
                <button
                  type="button"
                  className="sky-icon-btn sky-icon-btn--primary"
                  disabled={!area.cardIds.length || playback.starting === area.playlist.id}
                  onClick={() => play(area.playlist!.id)}
                  title={`Play ${area.label}`}
                  aria-label={`Play ${area.label}`}
                >
                  <IconPlay />
                </button>
                <button type="button" className="sky-link" onClick={() => openPlaylist(area.playlist!.id)}>
                  Open
                </button>
              </>
            ) : null}
          </div>
        )}
        renderCard={(card) =>
          card.kind === "tab" ? (
            <TabCard
              tab={card.tab}
              browserId={card.browser.id}
              browserName={browserDisplayLabel(card.browser)}
              saved={live.isSaved(card.tab.url)}
              busy={live.pendingKeys.has(tabRowKey(card.tab))}
              isPlayerTab={live.playerTabKey === `${card.browser.id}:${card.tab.tabId}`}
              actions={live.actions}
            />
          ) : (
            <SpaceTrackCard
              item={card.item}
              current={player.active && player.playlistId === card.playlist.id && player.currentItemId === card.item.id}
              playing={playerIsPlaying}
              busy={playback.starting === card.playlist.id}
              onPlay={() => play(card.playlist.id, card.item.id)}
              onOpen={() => void vault.openEntry(card.item.url, card.item.normalizedUrl)}
              onRemove={() => void vault.removeFromPlaylist(card.playlist.id, card.item.id)}
              onPlaylist={() => openPlaylist(card.playlist.id)}
            />
          )
        }
      />

      {/* Bottom Browser Filter & Aerial Orbit Dock (modeled on PilPod main BrowserDockBar) */}
      <SpaceDock
        towns={world.towns}
        selectedTownId={selectedTownId}
        playingTownIds={playingTownIds}
        orbitActive={orbitActive}
        totalCards={world.cards.length}
        onSelectAll={selectAll}
        onSelectTown={selectTownAndOrbit}
        onToggleOrbit={toggleOrbit}
      />

      {!browsers.length && !vault.vault.playlists.length ? (
        <div className="sky-space-welcome">
          <IconSky />
          <h3>Your space is ready</h3>
          <p>Connect a browser to bring its tabs into a floating island. Saved playlists appear in the Playlists town.</p>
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
  );
}
