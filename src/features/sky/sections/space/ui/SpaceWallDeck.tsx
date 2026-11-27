import { useLayoutEffect, type CSSProperties } from "react";
import "./SpaceWallDeck.css";
import { WALL_CLOCK_PX, WALL_DECK_PX, type WallDeck } from "../engine/plugins/wallDeck";
import { useMinuteClock } from "../hooks/useMinuteClock";
import { formatClock } from "../lib/clock";
import type { DeckView } from "../lib/deckView";
import { SpaceDeckBody, type DeckHandlers } from "./SpaceDeckBody";

type Props = DeckHandlers & {
  wallDeck: WallDeck;
  /** The playing playlist's controls, or null while nothing plays (the clock shows alone). */
  view: DeckView | null;
  /** The playlist's colour (its district's hue), when it has one. */
  hue: number | null;
};

/**
 * The clock and the playlist controls on the wall the camera faces, in the 4-walls room
 * (SPACE-103). The engine's wall deck plugin maps this node onto the wall; React only
 * fills it. Rendered only while the room has four walls; the clock ticks once a minute.
 *
 * The panel lets drags and the wheel through to Space (only its buttons and progress bar
 * take the pointer), so a large panel on the wall never gets in the way of moving around.
 */
export function SpaceWallDeck({ wallDeck, view, hue, ...handlers }: Props) {
  const now = useMinuteClock();
  const size = view ? WALL_DECK_PX : WALL_CLOCK_PX;
  useLayoutEffect(() => wallDeck.setSize(size), [wallDeck, size]);
  const time = formatClock(now);
  const style = {
    width: `${size.width}px`,
    height: `${size.height}px`,
    ...(hue === null ? null : { "--deck-hue": String(hue) }),
  } as CSSProperties;

  return (
    <div
      ref={wallDeck.setNode}
      className={`sky-space-wall-deck${view ? " has-controls" : ""}`}
      style={style}
      role="group"
      aria-label={view ? "Clock and playlist controls" : "Clock"}
      hidden
    >
      <time className="sky-space-wall-deck__clock" dateTime={time}>
        {time}
      </time>
      {view ? (
        <div className="sky-space-wall-deck__controls">
          <SpaceDeckBody view={view} {...handlers} />
        </div>
      ) : null}
    </div>
  );
}
