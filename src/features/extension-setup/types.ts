/**
 * Mirrors the Rust DTOs in `src-tauri/src/extension_setup/service.rs`.
 * Keep the two in sync — the field names here are the serde camelCase output.
 */

import type { ActivationState, BrowserProfileInfo } from "../../types/media";

export type { ActivationState };

/** Mirrors `extension_setup::engine::EngineFamily`. */
export type EngineFamily = "chromium" | "gecko";

/**
 * Mirrors `extension_setup::engine::StoreSupport`.
 *
 * - `native`      — one click from the listing
 * - `needsOptIn`  — works only after a one-time browser setting or helper add-on
 * - `unsupported` — cannot install a Chrome Web Store item at all
 */
export type StoreSupport = "native" | "needsOptIn" | "unsupported";

/**
 * Mirrors `extension_setup::install_probe::InstallState` — read from the
 * browser's own preferences, so it is known even before the extension ever
 * connects.
 */
export type InstallState = "notInstalled" | "disabled" | "installed";

/** Mirrors `service::ConnectAction`: what the Connect button opened. */
export type ConnectAction = "storeListing" | "extensionsPage" | "optionsPage";

export type ConnectOutcome = { action: ConnectAction; url: string };

/** One browser row in the setup screen. */
export type BrowserSetupInfo = {
  id: string;
  displayName: string;
  engine: EngineFamily;
  storeSupport: StoreSupport;
  extensionsPage: string | null;
  activationState: ActivationState;
  /** We can resolve its executable, so "Open in <Browser>" will work. */
  launchable: boolean;
  running: boolean;
  /** Companion found in one of its profiles, even if it never connected. */
  extensionOnDisk: boolean;
  /** Finer-grained than `extensionOnDisk`. Absent only on old payloads. */
  installState?: InstallState;
  iconUrl?: string | null;
  firstActivatedAt?: number;
  lastVerifiedAt?: number;
};

/** Everything the setup screen needs, from one `extension_setup_overview` call. */
export type SetupOverview = {
  storeUrl: string;
  browsers: BrowserSetupInfo[];
  onboardingDismissed: boolean;
  needsAttention: boolean;
  anyActive: boolean;
};

/**
 * The cheap slice of setup state — mirrors Rust `service::SetupGateState`.
 *
 * This is what the first-run gate and the menu badge run on. They are alive for
 * the whole session, so they must not pay `SetupOverview` prices: that command
 * walks every process, scans profile folders on disk, and carries a base64 PNG
 * per browser.
 */
export type SetupGateState = {
  onboardingDismissed: boolean;
  needsAttention: boolean;
  anyActive: boolean;
  /** Supported browsers the user could act on right now. 0 = no badge. */
  attentionCount: number;
};

export const EMPTY_GATE_STATE: SetupGateState = {
  onboardingDismissed: false,
  needsAttention: false,
  anyActive: false,
  attentionCount: 0,
};

export const EMPTY_OVERVIEW: SetupOverview = {
  storeUrl: "",
  browsers: [],
  onboardingDismissed: false,
  needsAttention: false,
  anyActive: false,
};

// ── One-click install across profiles (Rust `quick_install`) ──────────────

/** Mirrors `quick_install::InstallRoute`. */
export type InstallRoute = "registry" | "storePage";

/** Mirrors `quick_install::ProfileAction`: what happens in one ticked profile. */
export type ProfileAction =
  | "enablePrompt"
  | "storePage"
  | "extensionsPage"
  | "alreadyInstalled"
  | "unavailable";

/** One browser in the install picker. Mirrors `quick_install::InstallTarget`. */
export type InstallTarget = {
  osBrowserId: string;
  displayName: string;
  iconUrl?: string | null;
  canInstall: boolean;
  /** One-click (registry) install is possible for this browser here. */
  registryAvailable: boolean;
  /** PilPod's registry key is in place for this browser. */
  registryActive: boolean;
  profiles: BrowserProfileInfo[];
};

/** What the user ticked for one browser. */
export type InstallPick = { osBrowserId: string; profileDirs: string[] };

export type ProfilePlan = { dir: string; name: string; action: ProfileAction };

/** Mirrors `quick_install::BrowserPlan`. */
export type BrowserPlan = {
  osBrowserId: string;
  route: InstallRoute;
  /** Unticked profiles that would also be asked — why one-click wasn't used. */
  registryBlockedBy: string[];
  profiles: ProfilePlan[];
};

export type ProfileResult = ProfilePlan & { ok: boolean; error?: string };

/** Mirrors `quick_install::BrowserResult`. */
export type BrowserResult = {
  osBrowserId: string;
  route: InstallRoute;
  registryError?: string;
  profiles: ProfileResult[];
};

/** Tauri command names — one place to fix a typo. */
export const SETUP_COMMANDS = {
  overview: "extension_setup_overview",
  gateState: "extension_setup_gate_state",
  openListing: "extension_setup_open_listing",
  connect: "extension_setup_connect",
  openExtensionsPage: "extension_setup_open_extensions_page",
  skip: "extension_setup_skip",
  drop: "extension_setup_drop",
  restore: "extension_setup_restore",
  cancel: "extension_setup_cancel",
  setDismissed: "extension_setup_set_dismissed",
  reset: "extension_setup_reset",
  installTargets: "extension_install_targets",
  installPreview: "extension_install_preview",
  installApply: "extension_install_apply",
  installStopAuto: "extension_install_stop_auto",
} as const;
