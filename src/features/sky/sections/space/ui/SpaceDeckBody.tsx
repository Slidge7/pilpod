import type { MouseEvent } from "react";
import "./SpacePlaylistDeck.css";
import { IconPause, IconPlay, IconSkipBack, IconSkipForward, IconStop } from "../../../../../shared/ui/icons";
import { seekTarget, type DeckView } from "../lib/deckView";

export type DeckHandlers = {
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onStop: () => void;
  onSeek: (seconds: number) => void;
};

/**
 * What a playlist deck shows (SPACE-58): playlist and where it plays, the track title,
 * previous / play-pause / next / stop, "Track n of m", a progress bar (click to jump) and
 * "Up next" or the player's status. Shared by the floor deck (SpacePlaylistDeck) and the
 * wall deck (SpaceWallDeck); each styles it through its own root and `--deck-*` colours.
 */
export function SpaceDeckBody({
  view,
  onTogglePlay,
  onPrev,
  onNext,
  onStop,
  onSeek,
}: { view: DeckView } & DeckHandlers) {
  const { progress } = view;

  // offsetX is in the bar's own (untransformed) coordinates, so the deck's perspective (on
  // the floor or on a wall) does not change where a click lands.
  const seek = (event: MouseEvent<HTMLElement>) => {
    if (!progress?.canSeek) return;
    const bar = event.currentTarget;
    if (bar.offsetWidth <= 0) return;
    onSeek(seekTarget(progress, event.nativeEvent.offsetX / bar.offsetWidth));
  };

  return (
    <>
      <div className="sky-space-deck__head">
        <span className="sky-space-deck__playlist">{view.playlistName}</span>
        <span className="sky-space-deck__where">{view.where}</span>
        <span className="sky-space-deck__count">{view.trackLabel}</span>
      </div>
      <div className="sky-space-deck__title" title={view.title}>
        {view.title}
      </div>
      <div className="sky-space-deck__row">
        <button
          type="button"
          className="sky-space-deck__btn"
          onClick={onPrev}
          title="Previous track"
          aria-label="Previous track"
        >
          <IconSkipBack />
        </button>
        <button
          type="button"
          className="sky-space-deck__btn sky-space-deck__btn--main"
          onClick={onTogglePlay}
          title={view.playing ? "Pause" : "Play"}
          aria-label={view.playing ? "Pause" : "Play"}
        >
          {view.playing ? <IconPause /> : <IconPlay />}
        </button>
        <button
          type="button"
          className="sky-space-deck__btn"
          onClick={onNext}
          title="Next track"
          aria-label="Next track"
        >
          <IconSkipForward />
        </button>
        <button
          type="button"
          className="sky-space-deck__btn"
          onClick={onStop}
          title="Stop the playlist"
          aria-label="Stop"
        >
          <IconStop />
        </button>
        {progress ? (
          <>
            <span
              className={`sky-space-deck__bar${progress.canSeek ? " can-seek" : ""}`}
              onClick={seek}
              data-space-ui
              role="slider"
              aria-label="Position"
              aria-valuemin={0}
              aria-valuemax={Math.round(progress.duration)}
              aria-valuenow={Math.round(progress.current)}
              aria-valuetext={progress.label}
              title={progress.canSeek ? "Click to jump" : progress.label}
            >
              <span className="sky-space-deck__fill" style={{ width: `${(progress.ratio * 100).toFixed(2)}%` }} />
            </span>
            <span className="sky-space-deck__time">{progress.label}</span>
          </>
        ) : null}
      </div>
      {view.status ? (
        <div className="sky-space-deck__foot is-status" role="status">
          {view.status}
        </div>
      ) : view.upNext ? (
        <div className="sky-space-deck__foot" title={view.upNext}>
          Up next · {view.upNext}
        </div>
      ) : null}
    </>
  );
}
