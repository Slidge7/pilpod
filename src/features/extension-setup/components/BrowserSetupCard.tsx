import { useState } from "react";
import { canDrop, canSkip, diagnosisHint, primaryActionLabel } from "../lib/status";
import type { BrowserSetupInfo } from "../types";
import { StatusBadge } from "./StatusBadge";

/**
 * One browser row: icon, name, state, and the single most useful next action
 * plus Drop / Restore controls (available for any browser).
 */
export function BrowserSetupCard({
  browser,
  onActivate,
  onSkip,
  onDrop,
  onRestore,
}: {
  browser: BrowserSetupInfo;
  onActivate: (id: string) => void;
  onSkip: (id: string) => void;
  onDrop: (id: string) => void;
  onRestore: (id: string) => void;
}) {
  const [confirmDrop, setConfirmDrop] = useState(false);
  const action = primaryActionLabel(browser);
  const hint = diagnosisHint(browser);
  const isDropped = browser.activationState === "dropped";
  const isActive = browser.activationState === "active";
  const muted = isDropped || browser.storeSupport === "unsupported";

  const handleDropClick = () => {
    if (isActive && !confirmDrop) {
      setConfirmDrop(true);
      return;
    }
    setConfirmDrop(false);
    onDrop(browser.id);
  };

  return (
    <div
      className={`xs-card${muted ? " xs-card--muted" : ""}`}
      data-state={browser.activationState}
    >
      <div className="xs-card__main">
        {browser.iconUrl ? (
          <img className="xs-card__icon" src={browser.iconUrl} alt="" />
        ) : (
          <span className="xs-card__icon xs-card__icon--blank" aria-hidden="true" />
        )}

        <div className="xs-card__text">
          <div className="xs-card__name">{browser.displayName}</div>
          <StatusBadge browser={browser} />
        </div>

        <div className="xs-card__actions">
          {confirmDrop ? (
            <>
              <button
                type="button"
                className="xs-btn xs-btn--danger"
                onClick={handleDropClick}
              >
                Confirm drop
              </button>
              <button
                type="button"
                className="xs-btn xs-btn--ghost"
                onClick={() => setConfirmDrop(false)}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              {canSkip(browser) && (
                <button
                  type="button"
                  className="xs-btn xs-btn--ghost"
                  onClick={() => onSkip(browser.id)}
                >
                  Skip for now
                </button>
              )}
              {canDrop(browser) && (
                <button
                  type="button"
                  className="xs-btn xs-btn--ghost xs-btn--drop"
                  title={`Drop ${browser.displayName} from PilPod`}
                  onClick={handleDropClick}
                >
                  Drop
                </button>
              )}
              {action && (
                <button
                  type="button"
                  className={`xs-btn${
                    isActive || isDropped ? " xs-btn--ghost" : " xs-btn--primary"
                  }`}
                  onClick={() =>
                    isDropped ? onRestore(browser.id) : onActivate(browser.id)
                  }
                >
                  {action}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {hint && <p className="xs-card__hint">{hint}</p>}
    </div>
  );
}
