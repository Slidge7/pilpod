import type { BrowserProfileInfo } from "../../../types/media";
import type { BrowserResult, InstallTarget } from "../types";

/**
 * How a browser card installs:
 * - `oneClick`    — Chrome's registry install: one switch for the whole
 *                   browser, nothing is opened, Chrome asks on next use.
 * - `storePage`   — no silent method: the user picks profiles and PilPod opens
 *                   the store page in each.
 * - `unsupported` — cannot install the companion at all.
 */
export type CardMode = "oneClick" | "storePage" | "unsupported";

export function cardMode(target: InstallTarget): CardMode {
  if (!target.canInstall) return "unsupported";
  return target.registryAvailable ? "oneClick" : "storePage";
}

/** Profiles Chrome's one-click key reaches: every one without the companion. */
export function oneClickDirs(target: InstallTarget): string[] {
  return target.profiles.filter((p) => p.companion === "notInstalled").map((p) => p.dir);
}

/** Profiles a store-page card lets the user tick. */
export function tickableDirs(target: InstallTarget): string[] {
  return target.profiles
    .filter((p) => p.companion === "notInstalled" || p.companion === "removed")
    .map((p) => p.dir);
}

export function toggleDir(selected: readonly string[], dir: string): string[] {
  return selected.includes(dir) ? selected.filter((d) => d !== dir) : [...selected, dir];
}

/** Select every tickable profile, or clear when they are all selected. */
export function toggleAllDirs(selected: readonly string[], tickable: readonly string[]): string[] {
  const all = tickable.length > 0 && tickable.every((d) => selected.includes(d));
  return all ? [] : [...tickable];
}

export type StatusTone = "ok" | "wait" | "warn" | "muted";

/** A profile's line in its card, and the one-click fix it offers (if any). */
export type ProfileStatus = {
  text: string;
  tone: StatusTone;
  /** `turnOn` opens the extensions page; `storePage` opens the store listing. */
  fix?: "turnOn" | "storePage";
};

export function profileStatus(
  profile: BrowserProfileInfo,
  target: InstallTarget,
): ProfileStatus | null {
  const browser = target.displayName;
  switch (profile.companion) {
    case "installed":
      return { text: "Added", tone: "ok" };
    case "disabled":
      // A registry install sits switched off until the user says yes.
      return target.registryActive
        ? { text: `Waiting — click "Enable" in ${browser}`, tone: "wait", fix: "turnOn" }
        : { text: "Added, but turned off", tone: "warn", fix: "turnOn" };
    case "removed":
      return { text: "Removed here before", tone: "muted", fix: "storePage" };
    case "notInstalled":
      return target.registryActive && target.canInstall
        ? { text: `Arrives next time you open ${browser}`, tone: "wait" }
        : null;
  }
}

/** The line under a one-click card, before or after installing. */
export function oneClickSummary(target: InstallTarget): string {
  const browser = target.displayName;
  if (target.registryActive) {
    return `One-click install is on. ${browser} adds the companion to any profile without it and asks you to turn it on.`;
  }
  const reach = oneClickDirs(target).length;
  if (reach === 0) return "Every profile already has the companion.";
  const which =
    reach === target.profiles.length ? "every profile" : `the ${reach} profile${reach === 1 ? "" : "s"} without it`;
  return `Adds the companion to ${which}. ${browser} stays closed — next time you open it, click "Enable".`;
}

export type Feedback = { tone: "ok" | "error" | "info"; title: string; detail?: string };

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** What the user is told after a card's install button. */
export function installFeedback(result: BrowserResult, browser: string): Feedback {
  const failed = result.profiles.filter((p) => !p.ok);
  const done = result.profiles.filter((p) => p.ok);

  if (result.route === "registry") {
    if (result.registryError) {
      return {
        tone: "error",
        title: `Couldn't add it to ${browser}`,
        detail: `Windows refused the change: ${result.registryError}`,
      };
    }
    const added = done.filter((p) => p.action === "enablePrompt").length;
    return {
      tone: "ok",
      title: `Added to ${browser} — ${plural(added, "profile")}`,
      detail: `Nothing to do now. Next time you open ${browser}, it asks to turn on PilPod Companion — click "Enable" in each profile.`,
    };
  }

  const opened = done.filter((p) => p.action === "storePage" || p.action === "extensionsPage");
  if (opened.length === 0 && failed.length > 0) {
    return { tone: "error", title: `Couldn't open ${browser}`, detail: failed[0].error ?? undefined };
  }
  const onlyTurnOn = opened.length > 0 && opened.every((p) => p.action === "extensionsPage");
  const failNote =
    failed.length > 0 ? ` Couldn't open: ${failed.map((p) => p.name).join(", ")}.` : "";
  if (onlyTurnOn) {
    return {
      tone: "info",
      title: `Opened ${browser}'s extensions page`,
      detail: `Switch PilPod Companion on there.${failNote}`,
    };
  }
  return {
    tone: "info",
    title: `Opened the store page in ${plural(opened.length, "profile")}`,
    detail: `In each one, click "Add to ${browser}".${failNote}`,
  };
}
