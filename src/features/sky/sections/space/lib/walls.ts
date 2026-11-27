/** Wall shapes and fits for the Space skybox: shared by the settings store, the hook and the panel. */

export type SpaceWallShape = "dome" | "cylinder" | "box";

export const SPACE_WALL_SHAPE_OPTIONS: readonly {
  id: SpaceWallShape;
  label: string;
  title: string;
}[] = [
  {
    id: "dome",
    label: "360° Dome",
    title: "Seamless 360° equirectangular sky dome rising above the circular floor edge",
  },
  {
    id: "cylinder",
    label: "360° Ring",
    title: "Curved 360° panoramic cylinder wrapping 4 PilPod wallpapers around a circular floor",
  },
  {
    id: "box",
    label: "4 Walls",
    title: "4-wall square room wrapping PilPod's wallpapers",
  },
];

export type SpaceWallFit = "bottom" | "center" | "top" | "repeat" | "mirror" | "fit" | "stretch";

export const SPACE_WALL_FIT_OPTIONS: readonly {
  id: SpaceWallFit;
  label: string;
  title: string;
}[] = [
  { id: "bottom", label: "Bottom", title: "Fill wall width, anchored to the floor edge" },
  { id: "center", label: "Center", title: "Fill wall, centered vertically and horizontally" },
  { id: "top", label: "Top", title: "Fill wall width, anchored to the top of the image" },
  { id: "repeat", label: "Repeat", title: "Keep full image height and repeat horizontally across the wall" },
  { id: "mirror", label: "Mirror", title: "Keep full image height and repeat with seamless mirrored edges" },
  { id: "fit", label: "Fit", title: "Show the entire image uncropped, resting on the floor edge" },
  { id: "stretch", label: "Stretch", title: "Stretch the full image to cover the entire wall" },
];
