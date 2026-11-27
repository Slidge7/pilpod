import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import App from "./App";
import "./index.css";
import "./shared/ui/glass-float-shell.css";
import "./shared/ui/glass-appearance.css";
import { initDormancy, SKY_VISIBLE_EVENT, SPACE_VISIBLE_EVENT } from "./shared/dormant";
import {
  applyAppearance,
  readStoredAppearance,
  syncStoredAppearanceToHost,
} from "./theme/appearance";
import { migrateSpaceSettingsToDisk } from "./features/sky/sections/space/store/settings";
import {
  applyGlassStrength,
  readStoredGlassStrength,
} from "./theme/glassAppearance";

// Tells the injected stage agent that this document is PilPod's own, so it
// keeps its cinema layout and pointer lock off our pages. Module scripts run
// before `DOMContentLoaded`, i.e. before the agent acts on anything.
(window as unknown as { __PILPOD_STAGE_APP?: boolean }).__PILPOD_STAGE_APP = true;

applyAppearance(readStoredAppearance());
applyGlassStrength(readStoredGlassStrength());

// Windows that can be out of sight while alive follow their own visibility:
// the dashboard behind the widget chip, Sky when minimised, and standalone Space
// when minimised (so Space stops drawing). See `shared/dormant.ts`.
try {
  const label = getCurrentWebview().label;
  if (label === "main") {
    initDormancy();
    syncStoredAppearanceToHost();
    void migrateSpaceSettingsToDisk();
  } else if (label === "sky") {
    initDormancy(SKY_VISIBLE_EVENT);
  } else if (label === "space") {
    initDormancy(SPACE_VISIBLE_EVENT);
  }
} catch {
  /* not running under Tauri (plain browser dev) */
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
