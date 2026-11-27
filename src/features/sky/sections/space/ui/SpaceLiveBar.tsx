import { useEffect, useReducer, useSyncExternalStore } from "react";
import "./SpaceLiveBar.css";
import { IconOpenInTab, IconX } from "../../../../../shared/ui/icons";
import type { SpaceEngine } from "../engine/SpaceEngine";
import type { WebviewHost } from "../engine/plugins/webviewHost";
import { canOpenLive, livePageLimit, livePageSite, type LiveTabCard } from "../lib/livePage";

type Props = {
  engine: SpaceEngine;
  liveWebview: WebviewHost;
  /** Show the real tab in its browser. */
  onOpenInBrowser: (card: LiveTabCard) => void;
  /** The browser's name, for the button. */
  browserName: (card: LiveTabCard) => string;
};

/** Height of the bar plus its gap above the page (px). */
const BAR_SPACE = 44;

/**
 * The bar over a page open live in Space (SPACE-57): what it is, a way back (Esc does
 * the same, but not once the user has clicked into the page), and a way to the real
 * tab. It sits just above the presentation box, outside the native webview, which
 * covers anything under it.
 */
export function SpaceLiveBar({ engine, liveWebview, onOpenInBrowser, browserName }: Props) {
  const live = useSyncExternalStore(liveWebview.subscribe, liveWebview.state);
  // The box follows the stage size.
  const [, relayout] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!live.cardId) return;
    window.addEventListener("resize", relayout);
    return () => window.removeEventListener("resize", relayout);
  }, [live.cardId]);

  if (!live.cardId || !live.url) return null;
  const card = engine.getWorld().cards.find((c) => c.id === live.cardId);
  if (!card || !canOpenLive(card)) return null;

  const box = engine.presentBox();
  const limit = livePageLimit(live.url);
  const status = live.error ? "The page could not be opened here." : !live.shown && !live.ready ? "Loading…" : null;

  return (
    <div
      className="sky-space-live"
      data-space-ui
      role="toolbar"
      aria-label="Page open in Space"
      style={{ left: box.x, top: Math.max(8, box.y - BAR_SPACE), width: box.width }}
    >
      <button
        type="button"
        className="sky-btn sky-space-live__back"
        onClick={liveWebview.close}
        title="Back to Space (Esc)"
      >
        <IconX />
        Back
      </button>
      <span className="sky-space-live__title" title={live.url}>
        <strong>{card.tab.title || livePageSite(live.url)}</strong>
        <span>{livePageSite(live.url)}</span>
      </span>
      {status || limit ? (
        <span
          className={`sky-space-live__note${limit ? " is-warning" : ""}`}
          role="status"
          title={status ?? limit ?? ""}
        >
          {status ?? limit}
        </span>
      ) : null}
      <button
        type="button"
        className="sky-btn sky-space-live__browser"
        onClick={() => {
          onOpenInBrowser(card);
          liveWebview.close();
        }}
        title={`Show this tab in ${browserName(card)}`}
      >
        <IconOpenInTab />
        Open in {browserName(card)}
      </button>
    </div>
  );
}
