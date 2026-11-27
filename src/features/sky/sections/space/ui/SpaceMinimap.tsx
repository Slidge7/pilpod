import type { MouseEvent, RefObject } from "react";
import "./SpaceMinimap.css";
import type { SpaceTown, SpaceWorld } from "../lib/layout";
import { isCardPlaying } from "../lib/playing";

type Props = {
  world: SpaceWorld;
  selectedTownId: string | null;
  playingTrackKey: string | null;
  /** The engine moves the camera dot and view cone every frame. */
  marker: RefObject<SVGCircleElement | null>;
  cone: RefObject<SVGPathElement | null>;
  onSelectTown: (town: SpaceTown) => void;
  onFlyTo: (x: number, z: number) => void;
};

/** Bottom-left radar: islands, playing tabs, the camera and what it sees. */
export function SpaceMinimap({ world, selectedTownId, playingTrackKey, marker, cone, onSelectTown, onFlyTo }: Props) {
  const { bounds } = world;
  const viewMinX = bounds.minX - 240;
  const viewMinZ = bounds.minZ - 240;
  const viewW = bounds.maxX - bounds.minX + 480;
  const viewH = bounds.maxZ - bounds.minZ + 480;

  const flyToClick = (event: MouseEvent<SVGSVGElement>) => {
    if ((event.target as Element).closest("g[data-town-id]")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    onFlyTo(
      viewMinX + ((event.clientX - rect.left) / rect.width) * viewW,
      viewMinZ + ((event.clientY - rect.top) / rect.height) * viewH,
    );
  };

  return (
    <svg
      className="sky-space-minimap"
      data-space-ui
      viewBox={`${viewMinX} ${viewMinZ} ${viewW} ${viewH}`}
      aria-label="Tactical space radar minimap"
      onClick={flyToClick}
    >
      <defs>
        <radialGradient id="sky-radar-cone" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--sky-accent)" stopOpacity="0.45" />
          <stop offset="100%" stopColor="var(--sky-accent)" stopOpacity="0.04" />
        </radialGradient>
      </defs>
      <path ref={cone} className="sky-space-minimap__cone" fill="url(#sky-radar-cone)" pointerEvents="none" />
      {world.towns.map((town) => {
        const isSelected = selectedTownId === town.id;
        return (
          <g
            key={town.id}
            data-town-id={town.id}
            className={isSelected ? "is-selected" : undefined}
            role="button"
            tabIndex={0}
            aria-label={`Fly to and orbit ${town.label}`}
            onClick={(e) => {
              e.stopPropagation();
              onSelectTown(town);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelectTown(town);
              }
            }}
          >
            <title>{`${town.label} (${town.count})`}</title>
            <rect
              x={town.x}
              y={town.z}
              width={town.w}
              height={town.d}
              rx={70}
              fill={`hsl(${town.hue} 60% 55% / ${isSelected ? 0.36 : 0.16})`}
              stroke={`hsl(${town.hue} 70% 58%)`}
              strokeWidth={isSelected ? 42 : 24}
            />
            <text
              x={town.x + town.w / 2}
              y={town.z + town.d / 2}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={Math.min(town.w / 4.5, 200)}
              fill="currentColor"
            >
              {town.label.slice(0, 2).toUpperCase()}
            </text>
          </g>
        );
      })}
      {world.cards
        .filter((card) => isCardPlaying(card, playingTrackKey))
        .map((card) => (
          <circle
            key={`live:${card.id}`}
            cx={card.x}
            cy={card.z}
            r={58}
            fill="var(--pilpod-playback-red)"
            pointerEvents="none"
          />
        ))}
      <circle
        ref={marker}
        r={78}
        fill="var(--sky-accent)"
        stroke="var(--pilpod-bg-card)"
        strokeWidth={28}
        pointerEvents="none"
      />
    </svg>
  );
}
