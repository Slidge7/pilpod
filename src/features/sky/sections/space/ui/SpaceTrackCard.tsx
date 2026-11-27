import type { MediaItem } from "../../../../vault";
import { IconOpenInTab, IconPause, IconPlay, IconTrash } from "../../../../../shared/ui/icons";
import { TabThumbnail } from "../../../ui/tab-card";
import { formatLength, trackTitle } from "../../../ui/format";
import { hostOf } from "../../../search/lib/text";
import { useConfirm } from "../../../ui/useConfirm";

type Props = {
  item: MediaItem;
  current: boolean;
  playing: boolean;
  busy: boolean;
  onPlay: () => void;
  onOpen: () => void;
  onRemove: () => void;
  onPlaylist: () => void;
};
/** Saved media use the same thumbnail, proportions, tokens and action row as live Sky cards. */
export function SpaceTrackCard({ item, current, playing, busy, onPlay, onOpen, onRemove, onPlaylist }: Props) {
  const remove = useConfirm(onRemove),
    title = trackTitle(item);
  return (
    <article className={`sky-card${current && playing ? " sky-card--playing" : ""}`} aria-busy={busy}>
      <button
        type="button"
        className="sky-card__open"
        onClick={onOpen}
        title={item.url}
        aria-label={`Open “${title}”`}
      />
      <div className="sky-card__media">
        <TabThumbnail
          tab={{
            tabId: 0,
            windowId: 0,
            url: item.url,
            title,
            media: {
              title,
              artworkUrl: item.artworkUrl ?? undefined,
              playbackState: current && playing ? "playing" : "paused",
            },
          }}
        />
        <div className="sky-card__badges">
          <span className={`sky-pill sky-pill--${current && playing ? "playing" : "player"}`}>
            {current && playing ? "Playing" : "Playlist track"}
          </span>
        </div>
        {item.durationSecs ? <span className="sky-card__time">{formatLength(item.durationSecs)}</span> : null}
      </div>
      <div className="sky-card__body">
        <h4 className="sky-card__title">{title}</h4>
        <p className="sky-card__meta">{item.artist || item.album || hostOf(item.url) || item.url}</p>
      </div>
      <div className="sky-card__actions">
        <button
          type="button"
          className="sky-icon-btn sky-icon-btn--primary"
          onClick={onPlay}
          disabled={busy}
          title={current && playing ? "Pause" : "Play from this track"}
          aria-label={current && playing ? "Pause" : "Play from this track"}
        >
          {current && playing ? <IconPause /> : <IconPlay />}
        </button>
        <button
          type="button"
          className="sky-icon-btn"
          onClick={onOpen}
          title="Open in a browser"
          aria-label="Open in a browser"
        >
          <IconOpenInTab />
        </button>
        <span className="sky-card__spacer" />
        <button type="button" className="sky-link" onClick={onPlaylist}>
          Playlist
        </button>
        <button
          type="button"
          className={`sky-icon-btn sky-icon-btn--danger${remove.armed ? " is-armed" : ""}`}
          onClick={remove.press}
          title={remove.armed ? "Press again to remove" : "Remove from playlist"}
          aria-label={remove.armed ? "Press again to remove" : "Remove from playlist"}
        >
          {remove.armed ? "Remove?" : <IconTrash />}
        </button>
      </div>
    </article>
  );
}
