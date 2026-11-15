import { useState } from "react";
import { DEFAULT_DURATION } from "../lib/durations";
import type { BlockDuration } from "../types";

/** Longest keyword Rust accepts (`logic::MAX_PHRASE_CHARS`). */
export const MAX_KEYWORD_CHARS = 100;

/**
 * State of the "block titles containing…" form. Logic only — each surface
 * (dashboard panel, Sky section) renders it in its own style.
 */
export function useKeywordForm(add: (phrase: string, duration: BlockDuration) => Promise<boolean>) {
  const [phrase, setPhrase] = useState("");
  const [duration, setDuration] = useState<BlockDuration>(DEFAULT_DURATION);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = phrase.trim().length > 0 && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    const ok = await add(phrase.trim(), duration);
    setBusy(false);
    if (ok) {
      setPhrase("");
      setError(null);
    } else {
      setError("Could not add that keyword.");
    }
  };

  return {
    phrase,
    setPhrase: (value: string) => {
      setPhrase(value);
      if (error) setError(null);
    },
    duration,
    setDuration,
    busy,
    error,
    canSubmit,
    submit,
  };
}
