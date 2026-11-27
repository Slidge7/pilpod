import { invoke } from "@tauri-apps/api/core";
import { OPEN_SKY_COMMAND } from "./constants";
import type { SectionId, SectionIntent } from "./navigation/route";

/** Mirrors `EVT_SKY_NAVIGATE` in `src-tauri/src/sky.rs`. */
export const SKY_NAVIGATE_EVENT = "sky://navigate";

export type SkyNavigatePayload = {
  section: string;
  intent?: SectionIntent | null;
};

/** Open the Sky window, or bring it forward if it is already open. */
export function openSkyWindow(): Promise<void> {
  return invoke<void>(OPEN_SKY_COMMAND);
}

/** Open/focus Sky and navigate directly to `section` (with optional intent). */
export function openSkySection(section: SectionId, intent?: SectionIntent | null): Promise<void> {
  return invoke<void>("open_sky_section", { section, intent: intent ?? null });
}

/** Consume any pending navigation queued while Sky was cold-starting. */
export function takePendingSkyNav(): Promise<SkyNavigatePayload | null> {
  return invoke<SkyNavigatePayload | null>("sky_take_pending_nav");
}
