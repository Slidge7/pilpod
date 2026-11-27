import { useSyncExternalStore } from "react";
import { browserDisplayLabel, tabRowKey } from "../../../../media-dashboard";
import { TabCard } from "../../../ui/tab-card";
import type { SpaceCard } from "../lib/layout";
import type { CardViewState, CardViewStore } from "../store/cardView";
import { SpaceTrackCard } from "./SpaceTrackCard";

/** What a track card's buttons do; read through a ref by the caller, so always current. */
export type TrackCardHandlers = {
  play: (playlistId: string, itemId: string) => void;
  open: (url: string, normalizedUrl: string) => void;
  remove: (playlistId: string, itemId: string) => void;
  openPlaylist: (playlistId: string) => void;
};

type Props = { card: SpaceCard; store: CardViewStore; handlers: { current: TrackCardHandlers } };

/** One mounted card's content: a live tab or a saved playlist track. */
export function SpaceCardContent({ card, store, handlers }: Props) {
  return card.kind === "tab" ? (
    <SpaceTabCardView card={card} store={store} />
  ) : (
    <SpaceTrackCardView card={card} store={store} handlers={handlers} />
  );
}

type TabCardSpace = Extract<SpaceCard, { kind: "tab" }>;
type TrackCardSpace = Extract<SpaceCard, { kind: "track" }>;

function SpaceTabCardView({ card, store }: { card: TabCardSpace; store: CardViewStore }) {
  const { tab, browser } = card;
  // Each value is read on its own, so this card re-renders only when one of its own
  // values changes.
  const saved = useSyncExternalStore(store.subscribe, () => store.get().isSaved(tab.url));
  const busy = useSyncExternalStore(store.subscribe, () => store.get().pendingKeys.has(tabRowKey(tab)));
  const isPlayerTab = useSyncExternalStore(
    store.subscribe,
    () => store.get().playerTabKey === `${browser.id}:${tab.tabId}`,
  );
  const actions = useSyncExternalStore(store.subscribe, () => store.get().actions);
  return (
    <TabCard
      tab={tab}
      browserId={browser.id}
      browserName={browserDisplayLabel(browser)}
      saved={saved}
      busy={busy}
      isPlayerTab={isPlayerTab}
      actions={actions}
    />
  );
}

function SpaceTrackCardView({
  card,
  store,
  handlers,
}: { card: TrackCardSpace; store: CardViewStore } & Pick<Props, "handlers">) {
  const { item, playlist } = card;
  const isCurrent = (s: CardViewState) =>
    s.playerActive && s.playerPlaylistId === playlist.id && s.currentItemId === item.id;
  const current = useSyncExternalStore(store.subscribe, () => isCurrent(store.get()));
  // The track card only ever shows "playing" together with "current", so the other
  // tracks do not re-render on play / pause.
  const playing = useSyncExternalStore(store.subscribe, () => {
    const s = store.get();
    return isCurrent(s) && s.playerIsPlaying;
  });
  const busy = useSyncExternalStore(store.subscribe, () => store.get().startingPlaylist === playlist.id);
  return (
    <SpaceTrackCard
      item={item}
      current={current}
      playing={playing}
      busy={busy}
      onPlay={() => handlers.current.play(playlist.id, item.id)}
      onOpen={() => handlers.current.open(item.url, item.normalizedUrl)}
      onRemove={() => handlers.current.remove(playlist.id, item.id)}
      onPlaylist={() => handlers.current.openPlaylist(playlist.id)}
    />
  );
}
