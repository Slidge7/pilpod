import { tabRowKey, type SearchTabMatch } from "../../../../media-dashboard";
import type { TabCardActions } from "../useLiveOverview";
import { TabCard } from "../../../ui/tab-card/TabCard";

type Props = {
  items: SearchTabMatch[];
  pendingKeys: ReadonlySet<string>;
  playerTabKey: string | null;
  actions: TabCardActions;
  isSaved: (url: string) => boolean;
};

/** Every live media session across all browsers, playing first. */
export function NowPlaying({
  items,
  pendingKeys,
  playerTabKey,
  actions,
  isSaved,
}: Props) {
  if (items.length === 0) return null;
  return (
    <section
      className="sky-section sky-section--spotlight"
      aria-label="Now playing"
    >
      <header className="sky-section__head">
        <h3 className="sky-section__heading">Now playing</h3>
        <span className="sky-section__counts">
          {items.length} media session{items.length === 1 ? "" : "s"}
        </span>
      </header>
      <div className="sky-section__body">
        <div className="sky-grid sky-grid--wide">
          {items.map(({ browserId, browserDisplayName, tab }) => (
            <TabCard
              key={`${browserId}:${tab.tabId}`}
              tab={tab}
              browserId={browserId}
              browserName={browserDisplayName}
              showBrowser
              isPlayerTab={playerTabKey === `${browserId}:${tab.tabId}`}
              busy={pendingKeys.has(tabRowKey(tab))}
              saved={isSaved(tab.url)}
              actions={actions}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
