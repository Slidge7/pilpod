import { useSyncExternalStore } from "react";
import { spaceSettings, type SpaceSettings } from "./settings";

/** Read Space settings in React; re-renders when the selected part changes. */
export function useSpaceSettings<T>(select: (settings: SpaceSettings) => T): T {
  const store = spaceSettings();
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
