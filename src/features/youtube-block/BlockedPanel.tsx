import { useId, useMemo, useState } from "react";
import "../history/History.css";
import "./BlockedPanel.css";
import { ConfirmButton } from "../history/components/ConfirmButton";
import { IconBlock, IconSearch } from "../../shared/ui/icons";
import { useKeywordForm, MAX_KEYWORD_CHARS } from "./hooks/useKeywordForm";
import { useNow } from "./hooks/useNow";
import { useYoutubeBlock } from "./hooks/useYoutubeBlock";
import { DURATIONS } from "./lib/durations";
import {
  EVENT_KIND_LABEL,
  eventDetail,
  eventSearchText,
  expiryLabel,
  expiryTitle,
  matchesTerms,
  ruleDetail,
  ruleSearchText,
  searchTerms,
  when,
} from "./lib/format";
import type { BlockDuration, BlockRule, ClearScope, RuleKind } from "./types";

type View = "blocked" | "mine" | "skipped";

const TABS: ReadonlyArray<{ view: View; label: string }> = [
  { view: "blocked", label: "Blocked" },
  { view: "mine", label: "Activity" },
  { view: "skipped", label: "Skipped" },
];

const CLEAR_SCOPE: Record<Exclude<View, "blocked">, ClearScope> = {
  mine: "mine",
  skipped: "skipped",
};

/** Order of the groups on the Blocked tab. */
const GROUPS: ReadonlyArray<{ kind: RuleKind; label: string }> = [
  { kind: "keyword", label: "Title keywords" },
  { kind: "channel", label: "Channels" },
  { kind: "video", label: "Videos" },
];

/**
 * Blocked, in the main window: title keywords, channels and videos the user
 * blocked (each with how long it lasts), what they did, and what PilPod
 * skipped. Same data as the Sky "Blocked" section; the rules themselves run in
 * Rust (`src-tauri/src/youtube_block`).
 */
export function BlockedPanel() {
  const api = useYoutubeBlock();
  const [view, setView] = useState<View>("blocked");
  const [search, setSearch] = useState("");
  const now = useNow(30_000, view === "blocked");
  const { byKind, activity, skipped } = api;

  const terms = useMemo(() => searchTerms(search), [search]);
  const filtering = terms.length > 0;

  const counts: Record<View, number> = {
    blocked: api.state.rules.length,
    mine: activity.length,
    skipped: skipped.length,
  };

  const events = (view === "mine" ? activity : skipped).filter((e) => matchesTerms(eventSearchText(e), terms));
  const groups = GROUPS.map((g) => ({
    ...g,
    rules: byKind[g.kind].filter((r) => matchesTerms(ruleSearchText(r), terms)),
  })).filter((g) => g.rules.length > 0);

  return (
    <section className="pilpod-history-panel pilpod-blk-panel" aria-label="Blocked on YouTube">
      <div className="pilpod-history-toolbar">
        <div className="pilpod-history-tabs" role="tablist" aria-label="Blocked lists">
          {TABS.map((t) => (
            <button
              key={t.view}
              type="button"
              role="tab"
              aria-selected={view === t.view}
              className={`pilpod-history-tab${view === t.view ? " pilpod-history-tab--active" : ""}`}
              onClick={() => setView(t.view)}
            >
              {t.label}
              <span className="pilpod-blk-count">{counts[t.view]}</span>
            </button>
          ))}
        </div>
        {view !== "blocked" && counts[view] > 0 ? (
          <ConfirmButton
            className="pilpod-history-textbtn pilpod-history-textbtn--danger"
            confirmLabel="Clear?"
            title="Clear this list"
            onConfirm={() => void api.clearHistory(CLEAR_SCOPE[view])}
          >
            Clear
          </ConfirmButton>
        ) : null}
      </div>

      {view === "blocked" ? <KeywordForm add={api.addKeyword} /> : null}

      <label className="pilpod-history-search">
        <IconSearch className="pilpod-history-search__icon" />
        <input
          type="search"
          className="pilpod-history-search__input"
          placeholder="Filter…"
          value={search}
          aria-label="Filter blocked items"
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>

      <p className="pilpod-blk-hint">
        Matching videos are skipped as soon as they play in a tab you are not looking at.
      </p>

      {view === "blocked" ? (
        groups.length === 0 ? (
          <Empty
            title={filtering ? "No match" : "Nothing blocked yet"}
            hint={
              filtering
                ? undefined
                : "Add a title keyword above, or use the block button on a playing YouTube video to block it or its channel."
            }
          />
        ) : (
          groups.map((g) => (
            <div key={g.kind} className="pilpod-blk-group">
              <h3 className="pilpod-blk-group__head">
                {g.label}
                <span className="pilpod-blk-count">{g.rules.length}</span>
              </h3>
              <ul className="pilpod-blk-list">
                {g.rules.map((r) => (
                  <RuleRow key={r.id} rule={r} now={now} onUnblock={() => void api.unblock(r.id)} />
                ))}
              </ul>
            </div>
          ))
        )
      ) : events.length === 0 ? (
        <Empty
          title={filtering ? "No match" : view === "mine" ? "No activity yet" : "Nothing skipped yet"}
          hint={
            filtering
              ? undefined
              : view === "mine"
                ? "What you block or unblock, and timed blocks that end, are listed here."
                : "Each time PilPod skips a blocked video it is recorded here."
          }
        />
      ) : (
        <ul className="pilpod-blk-list">
          {events.map((e) => (
            <li key={e.id} className="pilpod-blk-row">
              <span className={`pilpod-blk-kind pilpod-blk-kind--${e.kind}`}>{EVENT_KIND_LABEL[e.kind]}</span>
              <span className="pilpod-blk-main">
                <span className="pilpod-blk-title" title={e.title}>{e.title}</span>
                <span className="pilpod-blk-sub" title={e.url}>{eventDetail(e)} · {when(e.atMs)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function KeywordForm({ add }: { add: (phrase: string, duration: BlockDuration) => Promise<boolean> }) {
  const form = useKeywordForm(add);
  const inputId = useId();
  return (
    <form
      className="pilpod-blk-kw"
      onSubmit={(e) => {
        e.preventDefault();
        void form.submit();
      }}
    >
      <label className="pilpod-blk-kw__label" htmlFor={inputId}>
        Skip videos whose title contains
      </label>
      <div className="pilpod-blk-kw__row">
        <input
          id={inputId}
          className="pilpod-blk-kw__input"
          value={form.phrase}
          placeholder="A word or phrase"
          maxLength={MAX_KEYWORD_CHARS}
          autoComplete="off"
          onChange={(e) => form.setPhrase(e.target.value)}
        />
        <select
          className="pilpod-history-select pilpod-blk-kw__select"
          value={form.duration}
          aria-label="Block for"
          onChange={(e) => form.setDuration(e.target.value as BlockDuration)}
        >
          {DURATIONS.map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </select>
        <button type="submit" className="pilpod-blk-kw__add" disabled={!form.canSubmit}>
          Add
        </button>
      </div>
      {form.error ? <span className="pilpod-blk-kw__error">{form.error}</span> : null}
    </form>
  );
}

function RuleRow({ rule, now, onUnblock }: { rule: BlockRule; now: number; onUnblock: () => void }) {
  const timed = rule.expiresAtMs != null;
  return (
    <li className="pilpod-blk-row">
      <IconBlock className="pilpod-blk-icon" />
      <span className="pilpod-blk-main">
        <span className="pilpod-blk-title" title={rule.label}>
          {rule.kind === "keyword" ? `“${rule.label}”` : rule.label}
        </span>
        <span className="pilpod-blk-sub" title={rule.url ?? undefined}>
          {/* Expiry first: the detail (a URL for videos) is what truncates. */}
          <span
            className={`pilpod-blk-expiry${timed ? " pilpod-blk-expiry--timed" : ""}`}
            title={expiryTitle(rule)}
          >
            {expiryLabel(rule, now)}
          </span>
          {" · "}
          {ruleDetail(rule)}
        </span>
      </span>
      <ConfirmButton
        className="pilpod-history-textbtn"
        confirmLabel="Unblock?"
        title="Stop skipping these videos"
        onConfirm={onUnblock}
      >
        Unblock
      </ConfirmButton>
    </li>
  );
}

function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="pilpod-blk-empty">
      <strong>{title}</strong>
      {hint ? <span>{hint}</span> : null}
    </div>
  );
}
