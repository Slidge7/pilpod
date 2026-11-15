import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import "./Blocked.css";
import {
  DURATIONS,
  EVENT_KIND_LABEL,
  MAX_KEYWORD_CHARS,
  eventDetail,
  eventSearchText,
  expiryLabel,
  expiryTitle,
  matchesTerms,
  ruleDetail,
  ruleSearchText,
  searchTerms,
  useKeywordForm,
  useNow,
  useYoutubeBlock,
  when,
  type BlockDuration,
  type BlockEvent,
  type BlockRule,
  type ClearScope,
  type RuleKind,
} from "../../../youtube-block";
import { IconBlock, IconHistory, IconSkipForward } from "../../../../shared/ui/icons";
import { SectionSidebar } from "../../navigation/SidebarSlot";
import { ConfirmButton } from "../../ui/ConfirmButton";
import { EmptyState } from "../../ui/EmptyState";
import { FilterInput } from "../../ui/FilterInput";
import { SectionLayout } from "../../ui/SectionLayout";

type RuleView = RuleKind;
type HistoryView = "mine" | "skipped";
type View = RuleView | HistoryView;

type ViewInfo = {
  view: View;
  label: string;
  hint: string;
  Icon: ComponentType<{ className?: string }>;
};

const RULE_VIEWS: ReadonlyArray<ViewInfo & { view: RuleView; empty: string }> = [
  {
    view: "keyword",
    label: "Title keywords",
    hint: "Skip videos whose title contains a word",
    Icon: IconBlock,
    empty: "Add a word or phrase above — any video with it in the title is skipped.",
  },
  {
    view: "channel",
    label: "Channels",
    hint: "Every video of these channels",
    Icon: IconBlock,
    empty: "Use the block button on a playing YouTube tab in Live and choose “Whole channel”.",
  },
  {
    view: "video",
    label: "Videos",
    hint: "Single videos",
    Icon: IconBlock,
    empty: "Use the block button on a YouTube tab in Live to block that video.",
  },
];

const HISTORY_VIEWS: ReadonlyArray<ViewInfo & { view: HistoryView }> = [
  { view: "mine", label: "Your activity", hint: "Blocks, unblocks and ended blocks", Icon: IconHistory },
  { view: "skipped", label: "Skipped", hint: "Videos PilPod skipped for you", Icon: IconSkipForward },
];

const CLEAR_SCOPE: Record<HistoryView, ClearScope> = { mine: "mine", skipped: "skipped" };

const isRuleView = (v: View): v is RuleView => v === "keyword" || v === "channel" || v === "video";

/**
 * Blocked — YouTube title keywords, channels and videos the user blocked (each
 * for a set time or forever), what they did, and what PilPod skipped. The
 * rules live in Rust (`src-tauri/src/youtube_block`) and run whether or not
 * this window is open.
 */
export default function BlockedSection() {
  const api = useYoutubeBlock();
  const [view, setView] = useState<View>("keyword");
  const [search, setSearch] = useState("");
  const now = useNow(30_000, isRuleView(view));

  const terms = useMemo(() => searchTerms(search), [search]);
  const filter = search.trim();

  const counts: Record<View, number> = {
    keyword: api.byKind.keyword.length,
    channel: api.byKind.channel.length,
    video: api.byKind.video.length,
    mine: api.activity.length,
    skipped: api.skipped.length,
  };

  const current = [...RULE_VIEWS, ...HISTORY_VIEWS].find((v) => v.view === view)!;

  let body: ReactNode;
  if (isRuleView(view)) {
    const rules = api.byKind[view].filter((r) => matchesTerms(ruleSearchText(r), terms));
    const info = RULE_VIEWS.find((v) => v.view === view)!;
    body = (
      <>
        {view === "keyword" ? <KeywordForm add={api.addKeyword} /> : null}
        {rules.length === 0 ? (
          <EmptyState title={filter ? "No match" : `No ${info.label.toLowerCase()} blocked`}>
            {filter ? `Nothing here matches “${filter}”.` : info.empty}
          </EmptyState>
        ) : (
          <ul className="sky-blk">
            {rules.map((r) => (
              <RuleRow key={r.id} rule={r} now={now} onUnblock={() => void api.unblock(r.id)} />
            ))}
          </ul>
        )}
      </>
    );
  } else {
    const events = (view === "mine" ? api.activity : api.skipped).filter((e) =>
      matchesTerms(eventSearchText(e), terms),
    );
    body = (
      <EventList
        events={events}
        empty={
          filter ? (
            <EmptyState title="No match">Nothing in this list matches “{filter}”.</EmptyState>
          ) : view === "mine" ? (
            <EmptyState title="No activity yet">
              What you block or unblock, and timed blocks that end, are listed here.
            </EmptyState>
          ) : (
            <EmptyState title="Nothing skipped yet">
              Each time PilPod skips a blocked video it is recorded here.
            </EmptyState>
          )
        }
      />
    );
  }

  return (
    <>
      <SectionSidebar>
        <nav className="sky-subnav" aria-label="Blocked lists">
          <h2 className="sky-sidebar__heading">Blocked</h2>
          <SubnavList items={RULE_VIEWS} current={view} counts={counts} onPick={setView} />
          <h2 className="sky-sidebar__heading">History</h2>
          <SubnavList items={HISTORY_VIEWS} current={view} counts={counts} onPick={setView} />
        </nav>
        <section className="sky-card-panel" aria-label="How blocking works">
          <h2 className="sky-sidebar__heading">How it works</h2>
          <p className="sky-setting__hint">
            A video that matches a blocked keyword, channel or video is skipped the moment it plays in a
            tab you are not looking at. The tab you are watching is never touched. Timed blocks lift
            themselves when their time is up.
          </p>
        </section>
      </SectionSidebar>

      <SectionLayout
        label="Blocked on YouTube"
        title={current.label}
        meta={current.hint}
        actions={
          <>
            <FilterInput value={search} onChange={setSearch} placeholder="Filter" label="Filter this list" />
            {!isRuleView(view) && counts[view] > 0 ? (
              <ConfirmButton
                className="sky-textbtn sky-textbtn--danger"
                confirmLabel="Clear list?"
                onConfirm={() => void api.clearHistory(CLEAR_SCOPE[view])}
              >
                Clear list
              </ConfirmButton>
            ) : null}
          </>
        }
      >
        {body}
      </SectionLayout>
    </>
  );
}

function SubnavList({
  items,
  current,
  counts,
  onPick,
}: {
  items: ReadonlyArray<ViewInfo>;
  current: View;
  counts: Record<View, number>;
  onPick: (view: View) => void;
}) {
  return (
    <ul>
      {items.map((v) => (
        <li key={v.view}>
          <button
            type="button"
            className="sky-subnav__item"
            aria-current={current === v.view ? "true" : undefined}
            onClick={() => onPick(v.view)}
          >
            <v.Icon className="sky-subnav__icon" />
            <span className="sky-subnav__text">
              <span className="sky-subnav__label">{v.label}</span>
              <span className="sky-subnav__sub">{v.hint}</span>
            </span>
            <span className="sky-nav__count">{counts[v.view]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function KeywordForm({ add }: { add: (phrase: string, duration: BlockDuration) => Promise<boolean> }) {
  const form = useKeywordForm(add);
  return (
    <form
      className="sky-blk-kw"
      onSubmit={(e) => {
        e.preventDefault();
        void form.submit();
      }}
    >
      <input
        className="sky-input sky-blk-kw__input"
        value={form.phrase}
        placeholder="Skip videos whose title contains…"
        aria-label="Word or phrase to block in titles"
        maxLength={MAX_KEYWORD_CHARS}
        autoComplete="off"
        onChange={(e) => form.setPhrase(e.target.value)}
      />
      <select
        className="sky-select"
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
      <button type="submit" className="sky-btn sky-btn--primary" disabled={!form.canSubmit}>
        Block keyword
      </button>
      {form.error ? <p className="sky-inline-error sky-blk-kw__error">{form.error}</p> : null}
    </form>
  );
}

function RuleRow({ rule, now, onUnblock }: { rule: BlockRule; now: number; onUnblock: () => void }) {
  const timed = rule.expiresAtMs != null;
  return (
    <li className="sky-blk__row">
      <span className="sky-blk__main">
        <span className="sky-blk__title" title={rule.label}>
          {rule.kind === "keyword" ? `“${rule.label}”` : rule.label}
        </span>
        <span className="sky-blk__sub" title={rule.url}>
          {ruleDetail(rule)} · blocked {when(rule.blockedAtMs)}
        </span>
      </span>
      <span
        className={`sky-blk__expiry${timed ? " sky-blk__expiry--timed" : ""}`}
        title={expiryTitle(rule)}
      >
        {expiryLabel(rule, now)}
      </span>
      <ConfirmButton
        className="sky-textbtn"
        confirmLabel="Unblock?"
        title="Stop skipping these videos"
        onConfirm={onUnblock}
      >
        Unblock
      </ConfirmButton>
    </li>
  );
}

function EventList({ events, empty }: { events: BlockEvent[]; empty: ReactNode }) {
  if (events.length === 0) return <>{empty}</>;
  return (
    <ul className="sky-blk">
      {events.map((e) => (
        <li key={e.id} className="sky-blk__row">
          <span className={`sky-blk__kind sky-blk__kind--${e.kind}`}>{EVENT_KIND_LABEL[e.kind]}</span>
          <span className="sky-blk__main">
            <span className="sky-blk__title" title={e.title}>
              {e.title}
            </span>
            <span className="sky-blk__sub" title={e.url}>
              {eventDetail(e)}
            </span>
          </span>
          <span className="sky-blk__time">{when(e.atMs)}</span>
        </li>
      ))}
    </ul>
  );
}
