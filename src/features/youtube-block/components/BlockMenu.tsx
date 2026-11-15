import { useId, useState } from "react";
import "./BlockMenu.css";
import { IconBlock } from "../../../shared/ui/icons";
import type { BlockScope } from "../blockActions";
import type { BlockTarget } from "../lib/blockTarget";
import { DEFAULT_DURATION, DURATIONS, durationPhrase } from "../lib/durations";
import type { BlockDuration } from "../types";

/** Fixed menu box so the anchoring hook can place it before it renders. */
export const BLOCK_MENU_WIDTH = 264;
export const BLOCK_MENU_MAX_HEIGHT = 300;

/**
 * "What to block, and for how long" — the menu behind every block button.
 *
 * Presentational: the host owns placement, the dialog role and the actual
 * write (`onConfirm`), so the dashboard and Sky render the same menu in their
 * own popovers. The channel choice is shown only when the companion reported the
 * channel of this very video (see `blockTargetOf`).
 */
export function BlockMenu({
  target,
  onConfirm,
  onClose,
}: {
  target: BlockTarget;
  onConfirm: (scope: BlockScope, duration: BlockDuration) => Promise<void>;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<BlockScope>("video");
  const [duration, setDuration] = useState<BlockDuration>(DEFAULT_DURATION);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const durationLabelId = useId();

  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await onConfirm(scope, duration);
      onClose();
    } catch (err) {
      console.error("[youtube-block] block:", err);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pilpod-blk-menu">
      <div className="pilpod-blk-menu__head">
        <span>Block</span>
        <button type="button" className="pilpod-blk-menu__close" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>

      <div className="pilpod-blk-menu__targets" role="radiogroup" aria-label="What to block">
        <TargetOption
          checked={scope === "video"}
          onSelect={() => setScope("video")}
          label="This video"
          detail={target.title}
        />
        {target.channel ? (
          <TargetOption
            checked={scope === "channel"}
            onSelect={() => setScope("channel")}
            label="Whole channel"
            detail={target.channel.name}
          />
        ) : (
          <p className="pilpod-blk-menu__note">
            The channel appears here once the video has started playing.
          </p>
        )}
      </div>

      <div className="pilpod-blk-menu__section-label" id={durationLabelId}>
        For how long
      </div>
      <div className="pilpod-blk-menu__durations" role="radiogroup" aria-labelledby={durationLabelId}>
        {DURATIONS.map((d) => (
          <button
            key={d.value}
            type="button"
            role="radio"
            aria-checked={duration === d.value}
            className="pilpod-blk-menu__duration"
            aria-label={d.label}
            onClick={() => setDuration(d.value)}
          >
            {d.short}
          </button>
        ))}
      </div>

      <div className="pilpod-blk-menu__foot">
        {failed ? <span className="pilpod-blk-menu__error">Could not block — try again.</span> : null}
        <button type="button" className="pilpod-blk-menu__confirm" disabled={busy} onClick={() => void confirm()}>
          <IconBlock className="pilpod-icon--sm" />
          Block {scope === "channel" ? "channel" : "video"} {durationPhrase(duration)}
        </button>
      </div>
    </div>
  );
}

function TargetOption({
  checked,
  onSelect,
  label,
  detail,
}: {
  checked: boolean;
  onSelect: () => void;
  label: string;
  detail: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      className="pilpod-blk-menu__target"
      onClick={onSelect}
    >
      <span className="pilpod-blk-menu__radio" aria-hidden="true" />
      <span className="pilpod-blk-menu__target-text">
        <span className="pilpod-blk-menu__target-label">{label}</span>
        <span className="pilpod-blk-menu__target-detail" title={detail}>
          {detail}
        </span>
      </span>
    </button>
  );
}
