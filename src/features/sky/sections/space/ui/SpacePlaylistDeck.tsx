import "./SpacePlaylistDeck.css";
import type { PlaylistDeck } from "../engine/plugins/playlistDeck";
import type { DeckView } from "../lib/deckView";
import { SpaceDeckBody, type DeckHandlers } from "./SpaceDeckBody";

type Props = DeckHandlers & {
  deck: PlaylistDeck;
  /** Null while nothing plays: the deck is not rendered. */
  view: DeckView | null;
};

/**
 * The playing playlist's controls, lying on the floor by its district like the district
 * pad itself (SPACE-58). The engine's playlist deck plugin lays this node on the floor;
 * React only fills it. Playback stays in the same player (PilPod's player window or the
 * browser tab).
 */
export function SpacePlaylistDeck({ deck, view, ...handlers }: Props) {
  if (!view) return null;
  return (
    <div ref={deck.setNode} className="sky-space-deck" data-space-ui role="group" aria-label="Playlist controls" hidden>
      <SpaceDeckBody view={view} {...handlers} />
    </div>
  );
}
