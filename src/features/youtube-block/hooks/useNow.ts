import { useEffect, useState } from "react";

/**
 * The current time, refreshed every `everyMs` while `enabled` — enough to keep
 * "2h 15m left" labels honest without re-rendering every second.
 */
export function useNow(everyMs = 30_000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs, enabled]);
  return now;
}
