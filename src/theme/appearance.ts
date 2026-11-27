import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const THEME_STORAGE_KEY = "pilpod-theme";
/** Mirrors `EVT_THEME_CHANGED` in `src-tauri/src/space.rs`. */
export const THEME_CHANGED_EVENT = "theme://changed";

export type AppearanceMode = "light" | "dark";

export function readStoredAppearance(): AppearanceMode {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "light") return "light";
    if (raw === "dark") return "dark";
  } catch {
    /* private mode / SSR */
  }
  return "dark";
}

export function applyAppearance(mode: AppearanceMode): void {
  document.documentElement.classList.toggle("dark", mode === "dark");
  document.documentElement.style.colorScheme =
    mode === "dark" ? "dark" : "light";
}

export function persistAppearance(mode: AppearanceMode): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    /* ignore */
  }
  // Also broadcast through Rust so windows in isolated WebView2 environments (Space) follow live.
  void invoke("theme_set", { mode }).catch(() => {});
}

/**
 * Push this window's stored theme into Rust once on startup (`main`), so isolated
 * windows opened afterwards immediately read the right mode from `theme_get`.
 */
export function syncStoredAppearanceToHost(): void {
  void invoke("theme_set", { mode: readStoredAppearance() }).catch(() => {});
}

/**
 * Keep this document's appearance in step with the choice made in another
 * window sharing the same WebView2 environment (dashboard ↔ Sky).
 */
export function followStoredAppearance(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY) applyAppearance(readStoredAppearance());
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/**
 * Keep an isolated window (separate WebView2 `data_directory`, e.g. standalone Space)
 * in step with PilPod's Dark/Light mode via Rust's `theme_get` + `theme://changed`.
 */
export function followHostAppearance(): () => void {
  let alive = true;
  let unlisten: (() => void) | null = null;

  const applyIfValid = (raw: unknown) => {
    if (!alive) return;
    if (raw === "light" || raw === "dark") applyAppearance(raw);
  };

  void invoke<string>("theme_get")
    .then(applyIfValid)
    .catch(() => {});

  void listen<string>(THEME_CHANGED_EVENT, (event) => applyIfValid(event.payload))
    .then((stop) => {
      if (!alive) stop();
      else unlisten = stop;
    })
    .catch(() => {});

  return () => {
    alive = false;
    unlisten?.();
  };
}
