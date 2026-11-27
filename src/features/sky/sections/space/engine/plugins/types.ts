import type { CameraState, Projection, SpaceCamera } from "../../lib/camera";
import type { SpaceWorld } from "../../lib/layout";
import type { SpaceRoomBounds } from "../../lib/wallSkybox";
import type { PowerMode } from "../power";
import type { FrameKind } from "../scheduler";

/**
 * The Space plugin contract (plans/SPACE_ENGINE.md §4).
 *
 * A plugin is a feature that lives on top of the engine without changing it: the
 * live webview host and the 3D playlist controls are the first two. It reads the
 * world and the camera, asks for frames, and is told about every frame drawn and
 * every power-mode change. It never moves the camera, never edits the world and
 * never calls `requestAnimationFrame` itself: the engine owns all of that.
 *
 * A feature that needs more than this changes the contract (and §4) first.
 */

/** The camera as a plugin sees it: where it is and how to project, nothing that moves it. */
export type ReadonlyCamera = {
  readonly current: Readonly<CameraState>;
  readonly goal: Readonly<CameraState>;
  /** Stage size in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** World point to stage pixels (CSS px from the stage's top-left). */
  project: (point: { x: number; y: number; z: number }) => Projection;
  /** Where the camera itself is in the world (not the point it looks at). */
  readonly position: { x: number; y: number; z: number };
};

/** A rectangle in CSS pixels. */
export type ScreenRect = { x: number; y: number; width: number; height: number };

/** What the engine hands a plugin when it is added. */
export type SpacePluginContext = {
  /** The current world. A new object whenever browsers, tabs or playlists change; never edit it. */
  world: () => Readonly<SpaceWorld>;
  camera: ReadonlyCamera;
  /** The current power mode. "frozen" while Space is not attached to a stage. */
  mode: () => PowerMode;
  /**
   * Ask for a frame. "motion" runs at the display rate; "ambient" is capped by the
   * power mode. No effect while frozen: the engine draws once when it thaws.
   */
  requestFrame: (kind?: FrameKind) => void;
  /**
   * Where a card's DOM card was drawn in the last frame, in stage pixels (the same box
   * the card's node is placed in). Null when the card is not shown as a DOM card: off
   * screen, too small, drawn on the canvas, or no such card.
   */
  cardRect: (cardId: string) => ScreenRect | null;
  /** The stage's box in the Sky window (CSS px from the window's top-left). Null while detached. */
  stageRect: () => ScreenRect | null;
  /**
   * Lift a card out of the scene into the presentation box (null puts it back). Animated;
   * `moving` is true until it arrives. The engine puts it back by itself when the focus
   * leaves the card, the camera moves after it settled, or the card disappears.
   */
  presentCard: (cardId: string | null) => void;
  /** The card being presented (or on its way), else null. */
  presentedCardId: () => string | null;
  /** Where a presented card ends up (stage px). */
  presentBox: () => ScreenRect;
  /**
   * The room the walls were drawn with in the last frame: its bounds on the floor, wall
   * height and shape (box, cylinder or dome). Null while no walls are drawn (walls off,
   * no wallpaper yet, no WebGL, or detached). Read it in `onFrame`: it is that frame's room.
   */
  room: () => Readonly<SpaceRoomBounds> | null;
};

/** Passed to `onFrame` after the engine has drawn the scene and placed the cards. */
export type PluginFrame = {
  /** Seconds since the previous frame (capped at 0.05, like the camera). */
  readonly dt: number;
  /** Frame time in seconds, for phase-based animation. */
  readonly time: number;
  /** The camera moved this frame. */
  readonly cameraMoving: boolean;
  /** The camera or any card moved this frame. Native overlays hide while this is true (§6.1). */
  readonly moving: boolean;
};

export type SpacePlugin = {
  /** Unique per engine. Adding a second plugin with the same id replaces the first. */
  readonly id: string;
  /** Once per drawn frame, after the scene. Keep it allocation-free. */
  onFrame?: (frame: PluginFrame) => void;
  /** The power mode changed (frozen, background, idle, active). */
  onModeChange?: (mode: PowerMode) => void;
  /** Release everything: listeners, timers, native webviews. Called exactly once. */
  dispose: () => void;
};

/** How a plugin is added: the engine calls it once with the context. */
export type SpacePluginFactory = (context: SpacePluginContext) => SpacePlugin;

/** Build the read-only camera view of the engine's camera. */
export function readonlyCamera(camera: SpaceCamera): ReadonlyCamera {
  return {
    get current() {
      return camera.current;
    },
    get goal() {
      return camera.goal;
    },
    get width() {
      return camera.width;
    },
    get height() {
      return camera.height;
    },
    project: (point) => camera.project(point),
    get position() {
      return camera.position;
    },
  };
}
