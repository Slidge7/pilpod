import { memo, type CSSProperties } from "react";
import { resolveBrowserStatus, type BrowserConnectionStatus } from "../../../../media-dashboard";
import { IconMusicNote, IconPlay } from "../../../../../shared/ui/icons";
import { BrowserIcon, StatusBadge } from "../../../ui/StatusBadge";
import type { SpaceArea, SpaceTown } from "../lib/layout";

const hue = (value: number) => ({ "--space-hue": value }) as CSSProperties;

/** What the signs' buttons do. One stable object, so a sign re-renders only when what it shows changes. */
export type SignActions = {
  selectTown: (townId: string) => void;
  focusArea: (areaId: string) => void;
  playPlaylist: (playlistId: string) => void;
  openPlaylist: (playlistId: string) => void;
};

/**
 * The floating sign over a browser's island (or the Playlists town).
 *
 * The world is rebuilt on every live update with new town objects, so the sign passes
 * only what it shows to a memoised body: unchanged signs skip rendering (measured in
 * P3: re-rendering every sign took 2.6–5.8 ms per live update in a dev build with 500
 * test cards).
 */
export function TownSign({ town, actions }: { town: SpaceTown; actions: SignActions }) {
  return (
    <TownSignBody
      id={town.id}
      label={town.label}
      hue={town.hue}
      count={town.count}
      windows={town.areaIds.length}
      isBrowser={Boolean(town.browser)}
      iconUrl={town.browser?.iconUrl ?? null}
      status={town.browser ? resolveBrowserStatus(town.browser) : null}
      actions={actions}
    />
  );
}

type TownSignBodyProps = {
  id: string;
  label: string;
  hue: number;
  count: number;
  windows: number;
  isBrowser: boolean;
  iconUrl: string | null;
  status: BrowserConnectionStatus | null;
  actions: SignActions;
};

const TownSignBody = memo(function TownSignBody(props: TownSignBodyProps) {
  const { id, label, count, windows, isBrowser, iconUrl, status, actions } = props;
  return (
    <div className="sky-space-sign" style={hue(props.hue)}>
      <button
        type="button"
        className="sky-space-sign__focus"
        onClick={() => actions.selectTown(id)}
        title={`Aerial orbit ${label}`}
      >
        {isBrowser ? <BrowserIcon iconUrl={iconUrl} label={label} /> : <IconMusicNote />}
        <span>
          <strong>{label}</strong>
          <small>
            {count} {isBrowser ? "tabs" : "tracks"} · {windows} {isBrowser ? "windows" : "districts"}
          </small>
        </span>
      </button>
      {status ? <StatusBadge status={status} /> : <span className="sky-space-town-kind">Town</span>}
    </div>
  );
});

/** The label of a window (or playlist) district; playlists get Play and Open. Memoised like TownSign. */
export function DistrictSign({
  area,
  actions,
  playDisabled,
}: {
  area: SpaceArea;
  actions: SignActions;
  playDisabled: boolean;
}) {
  return (
    <DistrictSignBody
      id={area.id}
      label={area.label}
      hue={area.hue}
      emoji={area.playlist?.emoji ?? null}
      count={area.cardIds.length}
      playlistId={area.playlist?.id ?? null}
      playDisabled={playDisabled}
      actions={actions}
    />
  );
}

type DistrictSignBodyProps = {
  id: string;
  label: string;
  hue: number;
  emoji: string | null;
  count: number;
  playlistId: string | null;
  playDisabled: boolean;
  actions: SignActions;
};

const DistrictSignBody = memo(function DistrictSignBody(props: DistrictSignBodyProps) {
  const { id, label, emoji, count, playlistId, playDisabled, actions } = props;
  return (
    <div className="sky-space-district" style={hue(props.hue)}>
      <button type="button" className="sky-space-district__name" onClick={() => actions.focusArea(id)}>
        {emoji ? `${emoji} ` : ""}
        {label}
        <small>
          {count} {playlistId ? "tracks" : "tabs"}
        </small>
      </button>
      {playlistId ? (
        <>
          <button
            type="button"
            className="sky-icon-btn sky-icon-btn--primary"
            disabled={playDisabled}
            onClick={() => actions.playPlaylist(playlistId)}
            title={`Play ${label}`}
            aria-label={`Play ${label}`}
          >
            <IconPlay />
          </button>
          <button type="button" className="sky-link" onClick={() => actions.openPlaylist(playlistId)}>
            Open
          </button>
        </>
      ) : null}
    </div>
  );
});
