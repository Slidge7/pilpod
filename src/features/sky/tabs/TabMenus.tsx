import type { BrowserTab } from "../../../types/media";
import { IconBlock, IconBookmark, IconBookmarkFilled, IconSliders } from "../../../shared/ui/icons";
import {
  BLOCK_MENU_MAX_HEIGHT,
  BLOCK_MENU_WIDTH,
  BlockMenu,
  blockFromTab,
  type BlockTarget,
} from "../../youtube-block";
import { Popover, usePopover } from "../ui/Popover";
import { SaveTargetsPanel } from "./SaveTargetsPanel";
import { TabControlPanel } from "./TabControlPanel";
import "./Tabs.css";

const SAVE_SIZE = { width: 280, height: 440 };
const CONTROLS_SIZE = { width: 400, height: 300 };
const BLOCK_SIZE = { width: BLOCK_MENU_WIDTH, height: BLOCK_MENU_MAX_HEIGHT };

/**
 * The save button on a tab: filled when the tab is bookmarked, and the way
 * into "save to a collection / add to a playlist".
 */
export function SaveTabButton({
  tab,
  browserId,
  saved,
  isMedia,
}: {
  tab: BrowserTab;
  browserId: string;
  saved: boolean;
  isMedia: boolean;
}) {
  const p = usePopover(SAVE_SIZE);
  const label = saved ? "Saved — file it somewhere else" : isMedia ? "Save or add to a playlist" : "Save to bookmarks";
  return (
    <>
      <button
        ref={p.anchorRef}
        type="button"
        className={`sky-icon-btn${saved ? " sky-icon-btn--saved" : ""}`}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={p.open}
        onClick={p.toggle}
      >
        {saved ? <IconBookmarkFilled /> : <IconBookmark />}
      </button>
      <Popover {...p} width={SAVE_SIZE.width} label="Save this tab">
        <SaveTargetsPanel tab={tab} browserId={browserId} isMedia={isMedia} />
      </Popover>
    </>
  );
}

/**
 * The block button on a YouTube tab: block this video or its whole channel,
 * for 1 hour … forever. Render it only when `blockTargetOf(tab)` is non-null.
 */
export function BlockTabButton({ target, browserName }: { target: BlockTarget; browserName: string }) {
  const p = usePopover(BLOCK_SIZE);
  return (
    <>
      <button
        ref={p.anchorRef}
        type="button"
        className="sky-icon-btn sky-icon-btn--danger"
        title="Block this video or its channel"
        aria-label="Block this video or its channel"
        aria-haspopup="dialog"
        aria-expanded={p.open}
        onClick={p.toggle}
      >
        <IconBlock />
      </button>
      <Popover {...p} width={BLOCK_SIZE.width} label="Block on YouTube">
        <BlockMenu
          target={target}
          onConfirm={(scope, duration) => blockFromTab(target, scope, duration, browserName)}
          onClose={p.close}
        />
      </Popover>
    </>
  );
}

/** Opens the full control panel for one tab. */
export function TabControlsButton({
  tab,
  browserId,
  browserName,
}: {
  tab: BrowserTab;
  browserId: string;
  browserName: string;
}) {
  const p = usePopover(CONTROLS_SIZE);
  return (
    <>
      <button
        ref={p.anchorRef}
        type="button"
        className="sky-icon-btn"
        title="All controls for this tab"
        aria-label="All controls for this tab"
        aria-haspopup="dialog"
        aria-expanded={p.open}
        onClick={p.toggle}
      >
        <IconSliders />
      </button>
      <Popover {...p} width={CONTROLS_SIZE.width} label={`Controls for ${tab.title || "tab"}`}>
        <TabControlPanel tab={tab} browserId={browserId} browserName={browserName} onDone={p.close} />
      </Popover>
    </>
  );
}
