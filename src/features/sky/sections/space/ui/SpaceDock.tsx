import type { CSSProperties } from "react";
import "./SpaceDock.css";
import { ProfileAvatar } from "../../../../media-dashboard/components/ProfileAvatar";
import { IconMusicNote, IconSky } from "../../../../../shared/ui/icons";
import type { SpaceTown } from "../lib/layout";

type Props = {
  towns: readonly SpaceTown[];
  selectedTownId: string | null;
  playingTownIds: ReadonlySet<string>;
  orbitActive: boolean;
  totalCards: number;
  onSelectAll: () => void;
  onSelectTown: (town: SpaceTown) => void;
  onToggleOrbit: () => void;
};

function IconOrbitRing({ spinning }: { spinning: boolean }) {
  return (
    <svg
      className={`sky-space-orbit-svg${spinning ? " is-spinning" : ""}`}
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-24 12 12)" />
      <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
      <circle cx="19.8" cy="8.5" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Floating bottom browser filter dock inspired by PilPod's main view BrowserDockBar.
 * Selecting a browser flies the camera to its island and launches continuous aerial orbit.
 */
export function SpaceDock({
  towns,
  selectedTownId,
  playingTownIds,
  orbitActive,
  totalCards,
  onSelectAll,
  onSelectTown,
  onToggleOrbit,
}: Props) {
  const browserTowns = towns.filter((t) => Boolean(t.browser));
  const playlistTown = towns.find((t) => !t.browser) ?? null;
  const allActive = selectedTownId === null;

  return (
    <nav className="sky-space-dock" aria-label="Browser space filter dock" data-space-ui>
      <div className="sky-space-dock__bar" role="toolbar" aria-label="Navigate and filter browsers in Space">
        <button
          type="button"
          className={`sky-space-dock__btn sky-space-dock__btn--all${allActive ? " is-active" : ""}`}
          onClick={onSelectAll}
          aria-pressed={allActive}
          aria-label={`All browsers (${totalCards} items)`}
        >
          <span className="sky-space-dock__icon-wrap">
            <IconSky className="sky-space-dock__svg" />
          </span>
          {totalCards > 0 ? <span className="sky-space-dock__count">{totalCards}</span> : null}
          <span className="sky-space-dock__tip" role="tooltip">
            All Space · {totalCards} <kbd>0</kbd>
          </span>
        </button>

        {browserTowns.length > 0 ? <span className="sky-space-dock__sep" aria-hidden="true" /> : null}

        <div className="sky-space-dock__scroll">
          {browserTowns.map((town, idx) => {
            const browser = town.browser!;
            const isActive = selectedTownId === town.id;
            const isPlaying = playingTownIds.has(town.id);
            const hotkey = idx < 9 ? idx + 1 : null;
            return (
              <button
                key={town.id}
                type="button"
                className={[
                  "sky-space-dock__btn",
                  isActive ? "is-active" : "",
                  isActive && orbitActive ? "is-orbiting" : "",
                  isPlaying ? "is-playing" : "",
                  !browser.running ? "is-closed" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{ "--space-hue": town.hue } as CSSProperties}
                onClick={() => onSelectTown(town)}
                aria-pressed={isActive}
                aria-label={`Navigate and orbit ${town.label} (${town.count} tabs)`}
              >
                <span className="sky-space-dock__icon-wrap">
                  {browser.iconUrl ? (
                    <img
                      src={browser.iconUrl}
                      alt=""
                      className="sky-space-dock__img"
                      width={22}
                      height={22}
                      draggable={false}
                    />
                  ) : (
                    <span className="sky-space-dock__fallback" aria-hidden="true">
                      {town.label.charAt(0).toUpperCase()}
                    </span>
                  )}
                  {browser.profile && browser.profileLabel ? (
                    <ProfileAvatar
                      profile={browser.profile}
                      size={13}
                      title={null}
                      className="sky-space-dock__profile-badge"
                    />
                  ) : null}
                </span>
                {isPlaying ? <span className="sky-space-dock__live-dot" aria-hidden="true" /> : null}
                {town.count > 0 ? <span className="sky-space-dock__count">{town.count}</span> : null}
                <span className="sky-space-dock__tip" role="tooltip">
                  {isActive
                    ? `${town.label} · Click to unselect`
                    : `${town.label} · ${town.count} ${town.count === 1 ? "tab" : "tabs"}`}
                  {hotkey ? <kbd>{hotkey}</kbd> : null}
                </span>
              </button>
            );
          })}

          {playlistTown ? (
            <button
              key={playlistTown.id}
              type="button"
              className={[
                "sky-space-dock__btn",
                selectedTownId === playlistTown.id ? "is-active" : "",
                selectedTownId === playlistTown.id && orbitActive ? "is-orbiting" : "",
                playingTownIds.has(playlistTown.id) ? "is-playing" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={{ "--space-hue": playlistTown.hue } as CSSProperties}
              onClick={() => onSelectTown(playlistTown)}
              aria-pressed={selectedTownId === playlistTown.id}
              aria-label={`Navigate and orbit Playlists (${playlistTown.count} tracks)`}
            >
              <span className="sky-space-dock__icon-wrap">
                <IconMusicNote className="sky-space-dock__svg" />
              </span>
              {playingTownIds.has(playlistTown.id) ? (
                <span className="sky-space-dock__live-dot" aria-hidden="true" />
              ) : null}
              {playlistTown.count > 0 ? <span className="sky-space-dock__count">{playlistTown.count}</span> : null}
              <span className="sky-space-dock__tip" role="tooltip">
                Playlists · {playlistTown.count} {playlistTown.count === 1 ? "track" : "tracks"}
              </span>
            </button>
          ) : null}
        </div>

        <span className="sky-space-dock__sep" aria-hidden="true" />

        <button
          type="button"
          className={`sky-space-dock__btn sky-space-dock__btn--orbit${orbitActive ? " is-active is-orbiting" : ""}`}
          onClick={onToggleOrbit}
          aria-pressed={orbitActive}
          aria-label={orbitActive ? "Pause aerial orbit" : "Start aerial orbit"}
        >
          <span className="sky-space-dock__icon-wrap">
            <IconOrbitRing spinning={orbitActive} />
          </span>
          <span className="sky-space-dock__tip" role="tooltip">
            {orbitActive ? "Pause aerial orbit" : "Aerial orbit"} <kbd>Space</kbd>
          </span>
        </button>
      </div>
    </nav>
  );
}
