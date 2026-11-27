import { IconGrip, IconMaximize } from "../../../../../shared/ui/icons";
import { clamp } from "../lib/camera";
import { CARD_Y, MAX_CARD_Y, MIN_CARD_Y, type SpaceCard } from "../lib/layout";
import type { SpaceEngine } from "../engine/SpaceEngine";
import { canOpenLive, type LiveTabCard } from "../lib/livePage";

type Props = {
  card: SpaceCard;
  /** Reads the card's district and saves its new place (engine.moveCard). */
  engine: SpaceEngine;
  /** Open the tab's page live in Space (SPACE-57). Web tab cards only. */
  onOpenLive?: (card: LiveTabCard) => void;
};

const cardTitle = (card: SpaceCard) =>
  card.kind === "tab" ? card.tab.title : card.item.mediaTitle || card.item.pageTitle;

const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-20, 0],
  ArrowRight: [20, 0],
  ArrowUp: [0, -20],
  ArrowDown: [0, 20],
};

/**
 * The grip (drag in 3D, arrows nudge) and height (drag up / down, arrows, double-click
 * resets) handles above a card, and for web tabs "Open here" (the page live in Space). Pointer drags are handled by the engine through the
 * `data-space-drag` / `data-space-lift` attributes; the keyboard and double-click
 * paths are here.
 */
export function SpaceCardHandles({ card, engine, onOpenLive }: Props) {
  const area = () => engine.getWorld().areas.find((a) => a.id === card.areaId);
  const onMove = (x: number, z: number, y?: number) => engine.moveCard(card, x, z, y);
  return (
    <>
      <div className="sky-space-card__handle">
        <button
          type="button"
          data-space-drag={card.id}
          aria-label={`Move ${cardTitle(card)} in 3D space`}
          title="Drag to move in 3D (Ctrl+drag keeps flat height)"
          onKeyDown={(event) => {
            const delta = NUDGE[event.key];
            const home = area();
            if (!delta || !home) return;
            event.preventDefault();
            event.stopPropagation();
            onMove(card.x - home.x + delta[0], card.z - home.z + delta[1], card.y);
          }}
        >
          <IconGrip />
        </button>
        <button
          type="button"
          className={`sky-space-card__lift${Math.round(card.y) !== CARD_Y ? " is-elevated" : ""}`}
          data-space-lift={card.id}
          aria-label={`Adjust height of ${cardTitle(card)}`}
          title="Drag up / down to adjust card height · Double-click to reset height"
          onDoubleClick={(event) => {
            event.stopPropagation();
            const home = area();
            if (home) onMove(card.x - home.x, card.z - home.z, CARD_Y);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            const home = area();
            if (!home) return;
            event.preventDefault();
            event.stopPropagation();
            const y = clamp(card.y + (event.key === "ArrowUp" ? 20 : -20), MIN_CARD_Y, MAX_CARD_Y);
            onMove(card.x - home.x, card.z - home.z, y);
          }}
        >
          ↕ {Math.round(card.y)}
        </button>
      </div>
      {onOpenLive && canOpenLive(card) ? (
        <div className="sky-space-card__handle sky-space-card__handle--live">
          <button
            type="button"
            aria-label={`Open ${cardTitle(card)} here in Space`}
            title="Open this page here in Space"
            onClick={(event) => {
              event.stopPropagation();
              onOpenLive(card);
            }}
          >
            <IconMaximize />
          </button>
        </div>
      ) : null}
    </>
  );
}
