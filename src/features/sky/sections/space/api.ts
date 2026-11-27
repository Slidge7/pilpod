import { invoke } from "@tauri-apps/api/core";
import type { SectionIntent } from "../../navigation/route";

/**
 * Window/webview label of the standalone PilPod Space window.
 * Must match `SPACE_LABEL` in `src-tauri/src/space.rs` and `capabilities/space.json`.
 */
export const SPACE_LABEL = "space";

/** Mirrors `EVT_SPACE_INTENT` in `src-tauri/src/space.rs`. */
export const SPACE_INTENT_EVENT = "space://intent";

/** Open the standalone Space window (or focus it) with an optional navigation intent. */
export function openSpaceWindow(intent?: SectionIntent | null): Promise<void> {
  return invoke<void>("open_space_window", { intent: intent ?? null });
}

/** Consume any pending intent queued while the Space window was cold-starting. */
export function takePendingSpaceIntent(): Promise<SectionIntent | null> {
  return invoke<SectionIntent | null>("space_take_pending_intent");
}
