import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./QuickInstallPicker.css";
import { SETUP_COMMANDS, type InstallTarget } from "../types";
import { BrowserInstallCard } from "./BrowserInstallCard";

/** Profiles change on disk as the user clicks "Enable" in the browser. */
const REFRESH_MS = 3000;

/**
 * "Add the companion": one card per detected browser, each with its profiles
 * and its own install button (see `BrowserInstallCard`). Browsers that can't
 * install the companion are listed in one line at the end.
 */
export function QuickInstallPicker({
  onApplied,
  refreshKey = 0,
}: {
  onApplied?: () => void;
  /** Increment when browsers are dropped/restored so the picker reloads at once. */
  refreshKey?: number;
}) {
  const [targets, setTargets] = useState<InstallTarget[]>([]);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await invoke<InstallTarget[]>(SETUP_COMMANDS.installTargets);
      if (!alive.current) return;
      setTargets((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      setError(null);
    } catch (e) {
      if (alive.current) setError(String(e));
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load, refreshKey]);

  const changed = useCallback(() => {
    void load();
    onApplied?.();
  }, [load, onApplied]);

  const installable = targets.filter((t) => t.canInstall);
  const unsupported = targets.filter((t) => !t.canInstall);

  if (targets.length === 0 && !error) return null;

  return (
    <section className="xs-qi" aria-label="Add the companion to your browsers">
      <header className="xs-qi__head">
        <h3 className="xs-qi__title">Add the companion</h3>
        <p className="xs-qi__sub">Choose a browser and the profiles you want PilPod in.</p>
      </header>

      {installable.map((t) => (
        <BrowserInstallCard key={t.osBrowserId} target={t} onChanged={changed} />
      ))}

      {unsupported.length > 0 ? (
        <p className="xs-qi__unsupported">
          Can't add the companion: {unsupported.map((t) => t.displayName).join(", ")}
        </p>
      ) : null}

      {error ? <p className="xs-error">{error}</p> : null}
    </section>
  );
}
