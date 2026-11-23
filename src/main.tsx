import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import App from "./App";
import "./index.css";
import "./shared/ui/glass-float-shell.css";
import "./shared/ui/glass-appearance.css";
import { initDormancy } from "./shared/dormant";
import { applyAppearance, readStoredAppearance } from "./theme/appearance";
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

// Only the dashboard is ever hidden-but-alive (behind the widget chip), so
// only it follows its own visibility — see `shared/dormant.ts`.
try {
  if (getCurrentWebview().label === "main") initDormancy();
} catch {
  /* not running under Tauri (plain browser dev) */
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
