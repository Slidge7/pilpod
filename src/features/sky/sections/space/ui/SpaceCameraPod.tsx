import type { RefObject } from "react";
import "./SpaceCameraPod.css";
import { IconImage } from "../../../../../shared/ui/icons";
import type { SpaceEngine } from "../engine/SpaceEngine";
import type { SpaceWallState } from "../hooks/useSpaceWallpapers";

type Props = {
  engine: SpaceEngine;
  /** The engine writes the scale readout here every frame. */
  zoomLabel: RefObject<HTMLOutputElement | null>;
  wallState?: SpaceWallState;
  wallsOpen: boolean;
  helpOpen: boolean;
  onToggleWalls: () => void;
  onToggleHelp: () => void;
};

/** Button notches for the pod's + / − (the keyboard's + / − use 1.2). */
const POD_ZOOM_NOTCHES = 1.35;

function wallsTitle(wallState: SpaceWallState): string {
  if (!wallState.enabled) return "Space walls: Off (click to choose a 360° sky or wall wallpapers)";
  if (wallState.shape === "dome") return `360° Dome: ${wallState.activeLabel ?? "360° sky environment"}`;
  const name = wallState.shape === "cylinder" ? "360° Ring" : "4 Walls";
  return `${name}: ${wallState.activeLabel ?? "PilPod wallpapers"} (${wallState.fit})`;
}

/** Bottom-right: move in / out, scale, Fit, view angles, walls and help toggles. */
export function SpaceCameraPod({
  engine,
  zoomLabel,
  wallState,
  wallsOpen,
  helpOpen,
  onToggleWalls,
  onToggleHelp,
}: Props) {
  return (
    <div className="sky-space-controls" data-space-ui>
      <button
        type="button"
        className="sky-btn"
        onClick={() => engine.zoomStep(POD_ZOOM_NOTCHES)}
        aria-label="Move in"
        title="Move in (Scroll up or +)"
      >
        +
      </button>
      <output ref={zoomLabel} aria-label="View scale">
        100%
      </output>
      <button
        type="button"
        className="sky-btn"
        onClick={() => engine.zoomStep(-POD_ZOOM_NOTCHES)}
        aria-label="Move out"
        title="Move out (Scroll down or −)"
      >
        −
      </button>
      <button type="button" className="sky-btn" onClick={() => engine.selectAll()} title="Fit entire Space (0 or Home)">
        Fit
      </button>
      <button type="button" className="sky-btn" onClick={() => engine.viewAngle("top")} title="Top-down tactical view">
        Top
      </button>
      <button type="button" className="sky-btn" onClick={() => engine.viewAngle("aerial")} title="Aerial 3D view">
        Aerial
      </button>
      <button type="button" className="sky-btn" onClick={() => engine.viewAngle("floor")} title="Floor-level 3D view">
        Floor
      </button>
      {wallState ? (
        <button
          type="button"
          className={`sky-btn sky-space-walls-btn${wallsOpen || wallState.enabled ? " is-active" : ""}`}
          aria-label="Space wall wallpapers"
          aria-expanded={wallsOpen}
          onClick={onToggleWalls}
          title={wallsTitle(wallState)}
        >
          <IconImage />
        </button>
      ) : null}
      <button
        type="button"
        className={`sky-btn${helpOpen ? " is-active" : ""}`}
        aria-label="Navigation help"
        aria-expanded={helpOpen}
        onClick={onToggleHelp}
        title="Controls guide"
      >
        ?
      </button>
    </div>
  );
}
