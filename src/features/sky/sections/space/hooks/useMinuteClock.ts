import { useEffect, useState } from "react";
import { startMinuteClock } from "../lib/clock";

/** The current time, updated at the start of each minute while the caller is mounted. */
export function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  const [shown] = useState(now);
  // `shown` catches a minute that turned between the first render and this effect.
  useEffect(() => startMinuteClock(setNow, shown), [shown]);
  return now;
}
