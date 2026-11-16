import { describe, expect, it } from "vitest";
import type { BlockEvent, BlockRule } from "../../types";
import {
  eventDetail,
  expiryLabel,
  matchesTerms,
  remaining,
  ruleDetail,
  ruleSearchText,
  searchTerms,
} from "../format";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = 1_700_000_000_000;

const rule = (over: Partial<BlockRule>): BlockRule => ({
  id: "video:dQw4w9WgXcQ",
  kind: "video",
  value: "dQw4w9WgXcQ",
  label: "Song",
  url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  blockedAtMs: NOW,
  ...over,
});

const event = (over: Partial<BlockEvent>): BlockEvent => ({
  id: 1,
  kind: "skipped",
  ruleKind: "video",
  title: "Song",
  atMs: NOW,
  ...over,
});

describe("remaining", () => {
  it.each([
    [0, "<1m"],
    [59_000, "<1m"],
    [MIN, "1m"],
    [44 * MIN + 1, "45m"],
    [HOUR, "1h"],
    [2 * HOUR + 15 * MIN, "2h 15m"],
    [DAY, "1d"],
    [3 * DAY + 4 * HOUR, "3d 4h"],
    [-5 * MIN, "<1m"],
  ])("%d ms → %s", (left, label) => {
    expect(remaining(NOW + left, NOW)).toBe(label);
  });
});

describe("expiryLabel", () => {
  it("says Forever for permanent rules", () => {
    expect(expiryLabel(rule({}), NOW)).toBe("Forever");
  });
  it("counts down timed rules", () => {
    expect(expiryLabel(rule({ expiresAtMs: NOW + 3 * HOUR }), NOW)).toBe("3h left");
  });
});

describe("ruleDetail", () => {
  it("describes each kind", () => {
    expect(ruleDetail(rule({}))).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(ruleDetail(rule({ kind: "channel" }))).toBe("Every video of this channel");
    expect(ruleDetail(rule({ kind: "keyword", url: undefined }))).toBe("Titles containing this");
  });
});

describe("eventDetail", () => {
  it("explains why a video was skipped", () => {
    expect(eventDetail(event({ browserName: "Chrome", action: "next" }))).toBe(
      "Chrome · moved to the next video",
    );
    expect(eventDetail(event({ action: "close", ruleKind: "channel", reason: "Rick" }))).toBe(
      "closed the tab · channel Rick",
    );
    expect(eventDetail(event({ ruleKind: "keyword", reason: "lofi" }))).toBe(
      "moved to the next video · title has “lofi”",
    );
  });

  it("explains an escape from a same-channel loop", () => {
    expect(
      eventDetail(
        event({ browserName: "Edge", action: "escape", escapedFrom: "Rick Astley", escapeTo: "mix" }),
      ),
    ).toBe("Edge · moved away from channel Rick Astley’s suggestions (started a Mix from a video you watched)");
    expect(
      eventDetail(
        event({ action: "escape", escapedFrom: "Rick", escapeTo: "home", ruleKind: "channel", reason: "Rick" }),
      ),
    ).toBe("moved away from channel Rick’s suggestions (opened YouTube home)");
    expect(
      eventDetail(event({ action: "escape", escapeTo: "home", ruleKind: "keyword", reason: "lofi" })),
    ).toBe("moved away from a channel’s suggestions (opened YouTube home) · title has “lofi”");
  });

  it("describes the user's own actions", () => {
    expect(eventDetail(event({ kind: "blocked", ruleKind: "channel" }))).toBe("Channel · forever");
    expect(eventDetail(event({ kind: "blocked", ruleKind: "keyword", expiresAtMs: NOW + HOUR }))).toMatch(
      /^Keyword · until /,
    );
    expect(eventDetail(event({ kind: "expired", ruleKind: "keyword" }))).toBe("Keyword · block ended");
    expect(eventDetail(event({ kind: "unblocked", url: "https://x" }))).toBe("Video · https://x");
  });

  it("treats history written before rule kinds existed as videos", () => {
    const legacy = { ...event({ kind: "blocked" }), ruleKind: undefined } as unknown as BlockEvent;
    expect(eventDetail(legacy)).toBe("Video · forever");
  });
});

describe("search", () => {
  it("needs every term, case-insensitively", () => {
    const terms = searchTerms("  rick   SONG ");
    expect(terms).toEqual(["rick", "song"]);
    expect(matchesTerms("Rick Astley — Song", terms)).toBe(true);
    expect(matchesTerms("Rick Astley", terms)).toBe(false);
    expect(matchesTerms("anything", [])).toBe(true);
  });

  it("finds rules by label, link or value", () => {
    const r = rule({ kind: "channel", label: "Rick", value: "UCuAXFkgsw1L7xaCfnd5JJOw", url: undefined });
    expect(matchesTerms(ruleSearchText(r), searchTerms("ucuaxf"))).toBe(true);
  });
});
