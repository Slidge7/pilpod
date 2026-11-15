import { useCallback, useEffect, useMemo, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { youtubeBlockApi } from "../api";
import {
  EVT_YOUTUBE_BLOCK_CHANGED,
  type BlockDuration,
  type BlockEvent,
  type BlockRule,
  type ClearScope,
  type RuleKind,
  type YoutubeBlockState,
} from "../types";

const EMPTY: YoutubeBlockState = { rules: [], history: [] };

export type RulesByKind = Record<RuleKind, BlockRule[]>;

export interface YoutubeBlockApi {
  state: YoutubeBlockState;
  /** Active rules split by kind, each newest first. */
  byKind: RulesByKind;
  /** History split into the user's own activity and automatic skips. */
  activity: BlockEvent[];
  skipped: BlockEvent[];
  /** The first snapshot has arrived. */
  loaded: boolean;
  /** Resolves `false` when Rust refused the keyword (blank or too long). */
  addKeyword: (phrase: string, duration: BlockDuration) => Promise<boolean>;
  unblock: (ruleId: string) => Promise<void>;
  clearHistory: (scope: ClearScope) => Promise<void>;
}

/** The rules and their history, live: Rust pushes a snapshot on every change. */
export function useYoutubeBlock(): YoutubeBlockApi {
  const [state, setState] = useState<YoutubeBlockState>(EMPTY);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | null = null;

    // Listen first, then read: a change between the two is never missed.
    listen<YoutubeBlockState>(EVT_YOUTUBE_BLOCK_CHANGED, (e) => {
      if (alive) setState(e.payload);
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch((err: unknown) => console.error("[youtube-block] listen:", err));

    youtubeBlockApi
      .getState()
      .then((s) => {
        if (!alive) return;
        setState(s);
        setLoaded(true);
      })
      .catch((err: unknown) => console.error("[youtube-block] state:", err));

    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const byKind = useMemo<RulesByKind>(() => {
    const out: RulesByKind = { video: [], channel: [], keyword: [] };
    for (const r of state.rules) out[r.kind]?.push(r);
    return out;
  }, [state.rules]);

  const activity = useMemo(() => state.history.filter((e) => e.kind !== "skipped"), [state.history]);
  const skipped = useMemo(() => state.history.filter((e) => e.kind === "skipped"), [state.history]);

  const addKeyword = useCallback(async (phrase: string, duration: BlockDuration) => {
    try {
      await youtubeBlockApi.addKeyword({ phrase, duration });
      return true;
    } catch (err) {
      console.error("[youtube-block] add keyword:", err);
      return false;
    }
  }, []);

  const unblock = useCallback(async (ruleId: string) => {
    try {
      await youtubeBlockApi.remove(ruleId);
    } catch (err) {
      console.error("[youtube-block] unblock:", err);
    }
  }, []);

  const clearHistory = useCallback(async (scope: ClearScope) => {
    try {
      await youtubeBlockApi.clearHistory(scope);
    } catch (err) {
      console.error("[youtube-block] clear history:", err);
    }
  }, []);

  return { state, byKind, activity, skipped, loaded, addKeyword, unblock, clearHistory };
}
