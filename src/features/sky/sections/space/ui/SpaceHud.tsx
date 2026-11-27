import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import "./SpaceHud.css";
import {
  IconChevronRight,
  IconClose,
  IconGlobe,
  IconMaximize,
  IconMinimize,
  IconSky,
  IconX,
} from "../../../../../shared/ui/icons";
import { useWindowChrome } from "../../../shell/useWindowChrome";
import type { SpaceEngine } from "../engine/SpaceEngine";
import { AERIAL_SPEEDS, AERIAL_VIEW_PRESETS } from "../lib/camera";
import { isSpaceEscape } from "../lib/escape";
import type { SpaceWorld } from "../lib/layout";
import { matchingIds, navigableCards, type SelectionState } from "../store/selection";
import { useSpaceSettings } from "../store/useSpaceSettings";

type Props = {
  engine: SpaceEngine;
  world: SpaceWorld;
  selection: SelectionState;
  playingCount: number;
  onBack: () => void;
};

const hue = (value: number | undefined) =>
  value === undefined ? undefined : ({ "--space-hue": value } as CSSProperties);

/**
 * The heads-up display around the stage. Top left: Sky view, what is selected,
 * circling, Unselect, Now Playing, and the aerial bar. Top right: search and the
 * tab stepper. All actions go to the engine; nothing here touches the camera.
 */
export function SpaceHud({ engine, world, selection, playingCount, onBack }: Props) {
  const chrome = useWindowChrome();
  const searchInput = useRef<HTMLInputElement>(null);
  const aerial = useSpaceSettings((settings) => settings.aerial);
  const { townId, areaId, focusedCardId, query, orbiting } = selection;

  const town = townId ? world.towns.find((t) => t.id === townId) : undefined;
  const area = areaId ? world.areas.find((a) => a.id === areaId) : undefined;
  const matching = useMemo(() => matchingIds(world, query), [world, query]);
  const navigable = useMemo(() => navigableCards(world, selection, matching), [world, selection, matching]);
  const focusedIndex = focusedCardId ? navigable.findIndex((card) => card.id === focusedCardId) : -1;

  // The one Escape handler in Space: each press steps back one level (lib/escape.ts),
  // the same whether focus is on the stage, the HUD, the search box or nothing.
  // "/" jumps to the search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const inField = !!target?.closest("input,textarea,select,[contenteditable=true]");
      const search = searchInput.current;
      if (e.key === "Escape") {
        const escape = isSpaceEscape({
          key: e.key,
          defaultPrevented: e.defaultPrevented,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          inOtherField: inField && target !== search,
        });
        if (!escape) return;
        const searchFocused = !!search && document.activeElement === search;
        const step = engine.stepBack(searchFocused);
        if (!step) return;
        e.preventDefault();
        if (step === "clear-search" && searchFocused) search?.blur();
        return;
      }
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || inField) return;
      e.preventDefault();
      search?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);

  const summary = area
    ? `${area.cardIds.length} ${area.playlist ? "tracks" : "tabs"}`
    : town
      ? `${town.count} ${town.browser ? "tabs" : "tracks"} · ${town.areaIds.length} ${town.browser ? "windows" : "playlists"}`
      : `${world.towns.filter((t) => t.browser).length} browsers · ${world.cards.length} items`;

  return (
    <>
      <div className="sky-space-hud-left" data-space-ui>
        <div className="sky-space-hud-row">
          <div className="sky-space-drag-chip" data-tauri-drag-region title="Drag to move the Space window">
            <IconSky />
            <span data-tauri-drag-region>Space</span>
          </div>
          <button type="button" className="sky-btn sky-space-back" onClick={onBack} title="Open PilPod Sky window">
            <IconGlobe />
            Sky view
          </button>

          <div className="sky-space-telemetry" style={hue(town?.hue)}>
            <span className="sky-space-telemetry__sector">
              <strong>
                {area ? `${town ? `${town.label} · ` : ""}${area.label}` : town ? town.label : "All Space"}
              </strong>
              <small>{summary}</small>
            </span>
            {orbiting ? (
              <button
                type="button"
                className="sky-space-orbit-badge"
                onClick={() => engine.toggleOrbit()}
                title="Click or press Space to pause circling"
              >
                <span className="sky-space-orbit-badge__dot" aria-hidden="true" />
                Circling
              </button>
            ) : null}
            {town || area ? (
              <button
                type="button"
                className="sky-space-telemetry__clear"
                onClick={() => engine.selectAll()}
                title="Unselect area and show all (Esc or 0)"
                aria-label="Unselect area"
              >
                <span>Unselect</span>
                <IconX />
              </button>
            ) : null}
          </div>

          {playingCount > 0 ? (
            <button
              type="button"
              className="sky-space-now-playing"
              onClick={() => engine.jumpToNowPlaying()}
              title="Fly to currently playing tab"
            >
              <span className="sky-space-now-playing__pulse" aria-hidden="true" />
              <span>{playingCount === 1 ? "Now Playing" : `${playingCount} Playing`}</span>
            </button>
          ) : null}
        </div>

        {town || area || orbiting ? (
          <div
            className="sky-space-aerial-bar"
            role="toolbar"
            aria-label="Aerial view options for selected area"
            style={hue(town?.hue)}
          >
            <div className="sky-space-aerial-bar__group" role="group" aria-label="Camera angle presets">
              {AERIAL_VIEW_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`sky-space-aerial-chip${aerial.preset === preset.id ? " is-active" : ""}`}
                  onClick={() => engine.chooseAerialPreset(preset.id)}
                  title={preset.title}
                  aria-pressed={aerial.preset === preset.id}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <span className="sky-space-aerial-bar__sep" aria-hidden="true" />
            <div className="sky-space-aerial-bar__group" role="group" aria-label="Circling controls">
              <button
                type="button"
                className={`sky-space-aerial-chip${orbiting ? " is-active" : ""}`}
                onClick={() => engine.toggleOrbit()}
                title={orbiting ? "Pause circling (Space)" : "Start circling (Space)"}
                aria-pressed={orbiting}
              >
                {orbiting ? "● Circling" : "○ Still"}
              </button>
              {AERIAL_SPEEDS.map((speed) => (
                <button
                  key={speed.id}
                  type="button"
                  className={`sky-space-aerial-chip${orbiting && aerial.speed === speed.id ? " is-active" : ""}`}
                  onClick={() => engine.chooseAerialSpeed(speed.id)}
                  title={`${speed.label} circling speed`}
                  aria-pressed={orbiting && aerial.speed === speed.id}
                >
                  {speed.label}
                </button>
              ))}
              <button
                type="button"
                className={`sky-space-aerial-chip${aerial.reverse ? " is-active" : ""}`}
                onClick={() => engine.toggleAerialReverse()}
                title={
                  aerial.reverse
                    ? "Circling counter-clockwise (click to reverse)"
                    : "Circling clockwise (click to reverse)"
                }
                aria-label="Reverse circling direction"
                aria-pressed={aerial.reverse}
              >
                {aerial.reverse ? "↺" : "↻"}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="sky-space-hud-right" data-space-ui>
        <div className="sky-space-search">
          <input
            ref={searchInput}
            type="search"
            className="sky-space-search__input"
            value={query}
            onChange={(e) => engine.setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && navigable.length > 0) {
                e.preventDefault();
                engine.focusFirstMatch();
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
              onClick={() => engine.setQuery("")}
              aria-label="Clear search"
            >
              <IconX />
            </button>
          ) : null}
        </div>

        {navigable.length > 0 ? (
          <div className="sky-space-stepper" role="group" aria-label="Glide between tabs">
            <button
              type="button"
              className="sky-btn sky-space-stepper__btn"
              onClick={() => engine.stepCard(-1)}
              title="Previous tab (Shift+Tab)"
              aria-label="Fly to previous tab"
            >
              <IconChevronRight className="sky-space-stepper__prev" />
            </button>
            <span className="sky-space-stepper__label">
              {focusedIndex >= 0 ? `${focusedIndex + 1} / ${navigable.length}` : `${navigable.length} tabs`}
            </span>
            <button
              type="button"
              className="sky-btn sky-space-stepper__btn"
              onClick={() => engine.stepCard(1)}
              title="Next tab (Tab)"
              aria-label="Fly to next tab"
            >
              <IconChevronRight />
            </button>
          </div>
        ) : null}

        <div className="sky-space-window-controls" role="group" aria-label="Window controls">
          <button
            type="button"
            className="sky-window-btn"
            onClick={chrome.minimize}
            title="Minimize"
            aria-label="Minimize"
          >
            <IconMinimize />
          </button>
          <button
            type="button"
            className="sky-window-btn"
            onClick={chrome.toggleMaximize}
            title="Maximize"
            aria-label="Maximize"
          >
            <IconMaximize />
          </button>
          <button
            type="button"
            className="sky-window-btn sky-window-btn--close"
            onClick={chrome.close}
            title="Close Space"
            aria-label="Close Space"
          >
            <IconClose />
          </button>
        </div>
      </div>
    </>
  );
}
