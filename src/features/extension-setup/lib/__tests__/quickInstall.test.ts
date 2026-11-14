import { describe, expect, it } from "vitest";
import type { BrowserProfileInfo } from "../../../../types/media";
import type { BrowserResult, InstallTarget } from "../../types";
import {
  cardMode,
  installFeedback,
  oneClickDirs,
  oneClickSummary,
  profileStatus,
  tickableDirs,
  toggleAllDirs,
  toggleDir,
} from "../quickInstall";

function profile(dir: string, companion: BrowserProfileInfo["companion"] = "notInstalled"): BrowserProfileInfo {
  return { dir, name: dir, lastUsed: false, open: false, companion, canLaunch: true };
}

function target(over: Partial<InstallTarget> = {}): InstallTarget {
  return {
    osBrowserId: "chrome",
    displayName: "Google Chrome",
    canInstall: true,
    registryAvailable: true,
    registryActive: false,
    profiles: [
      profile("Default"),
      profile("Profile 2"),
      profile("Profile 3", "installed"),
      profile("Profile 4", "removed"),
      profile("Profile 5", "disabled"),
    ],
    ...over,
  };
}

describe("cardMode", () => {
  it("one-click for registry browsers, store page otherwise, unsupported when it can't install", () => {
    expect(cardMode(target())).toBe("oneClick");
    expect(cardMode(target({ registryAvailable: false }))).toBe("storePage");
    expect(cardMode(target({ canInstall: false }))).toBe("unsupported");
  });
});

describe("which profiles", () => {
  it("one-click reaches only profiles without it; store page also offers removed ones", () => {
    expect(oneClickDirs(target())).toEqual(["Default", "Profile 2"]);
    expect(tickableDirs(target())).toEqual(["Default", "Profile 2", "Profile 4"]);
  });

  it("toggles one and all", () => {
    expect(toggleDir([], "a")).toEqual(["a"]);
    expect(toggleDir(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleAllDirs(["a"], ["a", "b"])).toEqual(["a", "b"]);
    expect(toggleAllDirs(["a", "b"], ["a", "b"])).toEqual([]);
    expect(toggleAllDirs([], [])).toEqual([]);
  });
});

describe("profileStatus", () => {
  it("reads the companion state, and waits differently once one-click is on", () => {
    const t = target();
    expect(profileStatus(profile("x", "installed"), t)).toEqual({ text: "Added", tone: "ok" });
    expect(profileStatus(profile("x", "disabled"), t)?.fix).toBe("turnOn");
    expect(profileStatus(profile("x", "disabled"), t)?.text).toMatch(/turned off/);
    expect(profileStatus(profile("x", "removed"), t)?.fix).toBe("storePage");
    expect(profileStatus(profile("x"), t)).toBeNull();

    const on = target({ registryActive: true });
    expect(profileStatus(profile("x", "disabled"), on)?.text).toMatch(/click "Enable" in Google Chrome/);
    expect(profileStatus(profile("x"), on)?.text).toMatch(/next time you open Google Chrome/);
  });
});

describe("oneClickSummary", () => {
  it("before, after, and nothing to do", () => {
    expect(oneClickSummary(target())).toMatch(/the 2 profiles without it\. Google Chrome stays closed/);
    expect(oneClickSummary(target({ profiles: [profile("D"), profile("P")] }))).toMatch(/every profile/);
    expect(oneClickSummary(target({ registryActive: true }))).toMatch(/^One-click install is on/);
    expect(oneClickSummary(target({ profiles: [profile("D", "installed")] }))).toBe(
      "Every profile already has the companion.",
    );
  });
});

describe("installFeedback", () => {
  const result = (over: Partial<BrowserResult>): BrowserResult => ({
    osBrowserId: "chrome",
    route: "registry",
    profiles: [
      { dir: "Default", name: "Default", action: "enablePrompt", ok: true },
      { dir: "Profile 2", name: "Work", action: "enablePrompt", ok: true },
    ],
    ...over,
  });

  it("registry success says nothing was opened and what to click later", () => {
    const f = installFeedback(result({}), "Google Chrome");
    expect(f.tone).toBe("ok");
    expect(f.title).toBe("Added to Google Chrome — 2 profiles");
    expect(f.detail).toMatch(/Nothing to do now/);
  });

  it("registry failure is an error", () => {
    const f = installFeedback(result({ registryError: "access denied" }), "Google Chrome");
    expect(f).toEqual({
      tone: "error",
      title: "Couldn't add it to Google Chrome",
      detail: "Windows refused the change: access denied",
    });
  });

  it("store page: counts opened profiles and names failures", () => {
    const f = installFeedback(
      result({
        route: "storePage",
        profiles: [
          { dir: "a", name: "Home", action: "storePage", ok: true },
          { dir: "b", name: "Work", action: "storePage", ok: false, error: "no exe" },
        ],
      }),
      "Brave",
    );
    expect(f.title).toBe("Opened the store page in 1 profile");
    expect(f.detail).toBe('In each one, click "Add to Brave". Couldn\'t open: Work.');
  });

  it("turn-on only, and total failure", () => {
    expect(
      installFeedback(
        result({ route: "storePage", profiles: [{ dir: "a", name: "A", action: "extensionsPage", ok: true }] }),
        "Brave",
      ).title,
    ).toBe("Opened Brave's extensions page");
    expect(
      installFeedback(
        result({ route: "storePage", profiles: [{ dir: "a", name: "A", action: "storePage", ok: false, error: "no exe" }] }),
        "Brave",
      ),
    ).toEqual({ tone: "error", title: "Couldn't open Brave", detail: "no exe" });
  });
});
