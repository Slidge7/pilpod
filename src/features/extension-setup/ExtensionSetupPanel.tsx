import { useCallback, useState } from "react";
import "./ExtensionSetup.css";
import { BrowserSetupCard } from "./components/BrowserSetupCard";
import { SetupGuide } from "./components/SetupGuide";
import { QuickInstallPicker } from "./components/QuickInstallPicker";
import type { ExtensionSetupApi } from "./hooks/useExtensionSetup";

/**
 * The permanent "Browser Setup" section.
 *
 * Two views behind one component: the browser list, and the guide for one
 * browser. `OnboardingGate` renders this exact component on first run, so the
 * onboarding copy and the settings copy can never drift apart.
 */
export function ExtensionSetupPanel({
  api,
  /** Rendered under the list — the gate uses it for "Skip for now". */
  footer,
}: {
  api: ExtensionSetupApi;
  footer?: React.ReactNode;
}) {
  const { overview, loading, error } = api;
  const [openBrowserId, setOpenBrowserId] = useState<string | null>(null);
  const [pickerRevision, setPickerRevision] = useState(0);

  const open = api.browserById(openBrowserId ?? "");

  const activate = useCallback(
    (id: string) => {
      setOpenBrowserId(id);
      // Rust decides where to go from what's actually installed: the store, the
      // extensions page, or the companion's own settings.
      void api.connect(id);
    },
    [api],
  );

  const skip = useCallback(
    (id: string) => {
      void api.skip(id);
    },
    [api],
  );

  const drop = useCallback(
    (id: string) => {
      void api.drop(id).then(() => setPickerRevision((n) => n + 1));
    },
    [api],
  );

  const restore = useCallback(
    (id: string) => {
      void api.restore(id).then(() => setPickerRevision((n) => n + 1));
    },
    [api],
  );

  // Leaving the guide open on success would make the user close it themselves
  // for no reason; the list already shows "Connected".
  const handleDone = useCallback(() => {
    const t = setTimeout(() => setOpenBrowserId(null), 1600);
    return () => clearTimeout(t);
  }, []);

  if (open) {
    return (
      <div className="xs-panel">
        <SetupGuide
          browser={open}
          storeUrl={overview.storeUrl}
          onOpenListing={(id) => void api.openListing(id)}
          onConnect={(id) => void api.connect(id)}
          onRefresh={() => void api.refresh()}
          onOpenExtensionsPage={(id) => void api.openExtensionsPage(id)}
          onCopyStoreUrl={api.copyStoreUrl}
          onDone={handleDone}
          onBack={() => {
            if (open.activationState === "setupPending") void api.cancel(open.id);
            setOpenBrowserId(null);
          }}
        />
        {error && <p className="xs-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="xs-panel">
      <header className="xs-panel__head">
        <h2 className="xs-panel__title">Browser setup</h2>
        <p className="xs-panel__sub">
          PilPod uses a small companion extension to see tabs and control playback.
          Set it up in each browser you want to use.
        </p>
      </header>

      {/* Pick profiles and add the companion in one go (one-click where possible). */}
      <QuickInstallPicker
        refreshKey={pickerRevision}
        onApplied={() => void api.refresh()}
      />

      {loading && overview.browsers.length === 0 ? (
        <p className="xs-empty">Looking for browsers…</p>
      ) : overview.browsers.length === 0 ? (
        <p className="xs-empty">No browsers detected on this machine.</p>
      ) : (
        <>
          {overview.browsers.some((b) => b.activationState !== "dropped") ? (
            <div className="xs-list">
              {overview.browsers
                .filter((b) => b.activationState !== "dropped")
                .map((b) => (
                  <BrowserSetupCard
                    key={b.id}
                    browser={b}
                    onActivate={activate}
                    onSkip={skip}
                    onDrop={drop}
                    onRestore={restore}
                  />
                ))}
            </div>
          ) : null}

          {overview.browsers.some((b) => b.activationState === "dropped") ? (
            <section className="xs-dropped" aria-label="Dropped browsers">
              <h3 className="xs-section-label">Dropped browsers</h3>
              <div className="xs-list">
                {overview.browsers
                  .filter((b) => b.activationState === "dropped")
                  .map((b) => (
                    <BrowserSetupCard
                      key={b.id}
                      browser={b}
                      onActivate={activate}
                      onSkip={skip}
                      onDrop={drop}
                      onRestore={restore}
                    />
                  ))}
              </div>
            </section>
          ) : null}
        </>
      )}

      {error && <p className="xs-error">{error}</p>}
      {footer}
    </div>
  );
}
