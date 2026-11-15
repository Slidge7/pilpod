import { useMemo } from "react";
import { createPortal } from "react-dom";
import type { BrowserTab } from "../../types/media";
import { IconBlock } from "../../shared/ui/icons";
import { useAnchoredMenu } from "../vault";
import { blockFromTab } from "./blockActions";
import { BLOCK_MENU_MAX_HEIGHT, BLOCK_MENU_WIDTH, BlockMenu } from "./components/BlockMenu";
import { blockTargetOf } from "./lib/blockTarget";

type Props = {
  tab: Pick<BrowserTab, "url" | "title" | "media">;
  browserName?: string | null;
  /** Host surface's own icon-button class, so it blends in. */
  className: string;
};

/**
 * The block button on a dashboard tab row — renders only for YouTube videos.
 * Opens the block menu (this video or its whole channel, for 1 hour … forever);
 * Rust then skips matching videos whenever they play out of focus.
 */
export function BlockButton({ tab, browserName, className }: Props) {
  const target = useMemo(() => blockTargetOf(tab), [tab]);
  const { anchorRef, menuRef, open, toggle, close, pos } = useAnchoredMenu({
    width: BLOCK_MENU_WIDTH,
    height: BLOCK_MENU_MAX_HEIGHT,
  });

  if (!target) return null;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={className}
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
        title="Block this video or its channel"
        aria-label="Block this video or its channel"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <IconBlock />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              role="dialog"
              aria-label="Block on YouTube"
              className="pilpod-blk-menu-layer"
              style={{ top: pos.top, left: pos.left, width: BLOCK_MENU_WIDTH }}
              onClick={(e) => e.stopPropagation()}
            >
              <BlockMenu
                target={target}
                onConfirm={(scope, duration) => blockFromTab(target, scope, duration, browserName)}
                onClose={close}
              />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
