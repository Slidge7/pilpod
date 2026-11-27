import { useEffect, useState } from "react";
import "../../Sky.css";
import "../../ui/ui.css";
import { followHostAppearance } from "../../../../theme/appearance";
import { SkyDataProvider, useLiveBrowsers } from "../../data/SkyData";
import { PopoverLayerProvider } from "../../ui/Popover";
import SpaceSection from "./SpaceSection";
import { hydrateSpaceSettingsFromDisk } from "./store/settings";

/**
 * Standalone PilPod Space window root (`label === "space"`).
 *
 * Runs in its own isolated WebView2 environment (`space-webview`), receiving live
 * browser/vault/player broadcasts from Rust, syncing Dark/Light mode over
 * `theme://changed`, and persisting its own settings to `space_settings.json`.
 */
export function SpaceApp() {
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => followHostAppearance(), []);
  useEffect(() => {
    let alive = true;
    void hydrateSpaceSettingsFromDisk().finally(() => {
      if (alive) setHydrated(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <SkyDataProvider>
      <div className="sky-shell sky-shell--space">
        <PopoverLayerProvider>
          <SpaceErrorBanner />
          <div className="sky-body">
            <main className="sky-main">{hydrated ? <SpaceSection /> : null}</main>
          </div>
        </PopoverLayerProvider>
      </div>
    </SkyDataProvider>
  );
}

function SpaceErrorBanner() {
  const { controls } = useLiveBrowsers();
  if (!controls.error) return null;
  return (
    <div className="sky-alert" role="alert">
      <span>{controls.error}</span>
      <button type="button" className="sky-btn sky-btn--ghost" onClick={() => controls.setError(null)}>
        Dismiss
      </button>
    </div>
  );
}
