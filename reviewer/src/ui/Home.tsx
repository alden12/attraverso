import { useEffect, useMemo, useState } from "react";
import {
  filterOptions,
  filterRows,
  initialTicks,
  involvesMe,
  mergeTicks,
  otherReviews,
  inboxSchema,
  openLabel,
  pastReviews,
  reviewPrompt,
  rowsOf,
  type Filters,
  type Inbox,
  type ReviewSummary,
  type Row,
} from "../inbox/rows";
import { useRun, type RunState } from "./useRun";
import { VERDICT_LABEL } from "./context";
import { ReviewLinks } from "./Picker";
import { useCopy } from "./useCopy";
import { apiUrl, reviewHref } from "./pane";

/** A date as the list reads it: "today", "3 days ago", then the date itself past a fortnight. */
const ago = (iso: string, now = Date.now()) => {
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  return days < 14 ? `${days} days ago` : new Date(iso).toLocaleDateString();
};

const CHECKS: Record<NonNullable<Row["pr"]["checks"]>, { label: string; tone: string }> = {
  success: { label: "checks passed", tone: "ok" },
  pending: { label: "checks running", tone: "run" },
  failure: { label: "checks failed", tone: "bad" },
  error: { label: "checks errored", tone: "bad" },
  unknown: { label: "checks unknown", tone: "none" },
};

/**
 * Why the list is empty: nothing open, nothing involving the reader, only bots' (hidden), or the filters. `offered` is
 * the rows the Show choice leaves, which `bots` was counted over, so the two are compared like for like.
 */
const emptyNotice = (rows: Row[], offered: Row[], bots: number, filters: Filters) => {
  const total = rows.length;
  if (total === 0) return "No open pull requests.";
  if (!filters.everything && !rows.some(involvesMe))
    return `None of the ${total} open pull requests are yours or ask for your review.`;
  if (offered.length === bots && !filters.bots && filters.author === null) return "Only bots' pull requests are open.";
  return "None match these filters.";
};

/**
 * The review's pill: where it stands, and what it came to. A running review's step is `live` (`useRun`), with a
 * spinner until the run is done; then it says so, and the list's next refresh shows its verdict.
 */
function ReviewPill({ review, live }: { review: Row["review"]; live: RunState | null }) {
  if (review.kind === "none") return <span className="pill none">not reviewed</span>;
  if (review.kind === "running") {
    if (live?.at === "done") return <span className="pill ok">review finished</span>;
    return (
      <span className="pill run">
        <span className="spinner" aria-hidden="true" /> reviewing: {live?.at ?? review.step}
      </span>
    );
  }
  return review.kind === "current" ? (
    <span className="pill ok">reviewed: {VERDICT_LABEL[review.verdict]}</span>
  ) : (
    <span
      className="pill warn"
      title={`The PR has commits the review doesn't cover. Its verdict then: ${VERDICT_LABEL[review.verdict]}.`}
    >
      review out of date
    </span>
  );
}

/** Start a review, or send an out-of-date one back for the new head: copies what to ask Claude until the app can. */
function ReviewButton({ row, here }: { row: Row; here: string | null }) {
  const [copied, copy] = useCopy();
  const label = row.review.kind === "outdated" ? "Review again" : "Review";
  const prompt = reviewPrompt(row, here);
  return (
    <button className="action" onClick={() => copy(prompt)} title={`Copies, to ask Claude: ${prompt}`}>
      {copied ? "Prompt copied" : label}
    </button>
  );
}

function PrRow({ row, me, here, listed }: { row: Row; me: string; here: string | null; listed: number }) {
  const { pr, review } = row;
  // A run still going is asked about until it is done, on the local server only: its step and spinner stay current,
  // and the row says when it finishes, without opening anything or asking GitHub again.
  const running = review.kind === "running";
  const live = useRun(
    running ? review.name : "",
    running ? { at: review.step, waiting: true, written: review.reviewed } : null,
    running,
    // Each list GitHub answers is newer than what the row polled before it, so it starts the row's run again.
    String(listed),
  );
  const decisions = "decisions" in review ? review.decisions : 0;
  const canOpen = review.kind !== "none" && openLabel(review, live) === "Open review";
  return (
    <li className={`pr-row${row.needsYou ? " needs-you" : ""}`}>
      <div className="pr-meta">
        <span className="pr-ref">
          {pr.repo} #{pr.number}
        </span>
        <a className="github-link" href={pr.url} title="Open the PR on GitHub" aria-label="Open the PR on GitHub">
          <GitHubMark />
        </a>
        <span className={`author${pr.author === me ? " me" : ""}`}>
          <span className="avatar" aria-hidden="true">
            {pr.author.slice(0, 1).toUpperCase()}
          </span>
          {pr.author === me ? "you" : pr.author}
        </span>
        <span className="when">opened {ago(pr.createdAt)}</span>
      </div>
      {/* The title opens the review when there is one to open, and the PR on GitHub otherwise; GitHub has its own
          link beside the PR's number either way. */}
      <a className="pr-title" href={canOpen ? reviewHref(review.name) : pr.url}>
        {pr.draft && <span className="draft">Draft</span>}
        {pr.title}
      </a>
      <div className="pr-pills">
        {pr.checks && <span className={`pill ${CHECKS[pr.checks].tone}`}>{CHECKS[pr.checks].label}</span>}
        <ReviewPill review={review} live={live} />
        {pr.reviewRequested && <span className="pill warn">your review requested</span>}
        {row.mine && decisions > 0 && (
          <span className="pill warn">
            {decisions} {decisions === 1 ? "decision" : "decisions"} for you
          </span>
        )}
      </div>
      <div className="pr-actions">
        {/* A run with no review yet has nothing to open: the pill already shows its step, live, so the button only
            says so (Alden, 2026-11-24: a link there led somewhere that made no sense). */}
        {review.kind !== "none" && openLabel(review, live) === "Review running" && (
          <button className="action primary" disabled title="The review opens here once it is written">
            Review running
          </button>
        )}
        {canOpen && (
          <a className="action primary" href={reviewHref(review.name)}>
            Open review
          </a>
        )}
        {(review.kind === "none" || review.kind === "outdated") && <ReviewButton row={row} here={here} />}
      </div>
    </li>
  );
}

/** GitHub's mark, small, for the link to a PR's page beside its number. */
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

/** One filter: "All", then each value, as chips. */
function FilterChips({
  label,
  values,
  chosen,
  name,
  onChoose,
}: {
  label: string;
  values: string[];
  chosen: string | null;
  name: (value: string) => string;
  onChoose: (value: string | null) => void;
}) {
  return (
    <div className="chips" role="group" aria-label={label}>
      <span className="chips-label">{label}</span>
      {[null, ...values].map((value) => (
        <button key={value ?? "all"} aria-pressed={chosen === value} onClick={() => onChoose(value)}>
          {value === null ? "All" : name(value)}
        </button>
      ))}
    </div>
  );
}

/** Where the ticked repos are remembered, per browser: a convenience, so a blocked storage just means ticking again. */
const TICKED_KEY = "pr-reviewer:repos";
const savedTicks = (): string[] | null => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TICKED_KEY) ?? "null");
    return Array.isArray(saved) ? saved.filter((repo): repo is string => typeof repo === "string") : null;
  } catch {
    return null;
  }
};
const saveTicks = (repos: string[]) => {
  try {
    localStorage.setItem(TICKED_KEY, JSON.stringify(repos));
  } catch {
    // Not remembered this time; the ticks still apply to this page.
  }
};

/** The last list fetched, for the same ticked repos only, kept per browser so a reload draws something at once. */
const LAST_KEY = "pr-reviewer:last-list";
const repoKey = (repos: string[]) => [...repos].sort().join(" ");
const lastList = (repos: string[]): { at: string; inbox: Inbox } | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as { repos?: unknown; at?: unknown } | null;
    if (saved === null || saved.repos !== repoKey(repos) || typeof saved.at !== "string") return null;
    const parsed = inboxSchema.safeParse((saved as { inbox?: unknown }).inbox);
    return parsed.success ? { at: saved.at, inbox: parsed.data } : null;
  } catch {
    return null;
  }
};
const saveLastList = (repos: string[], inbox: Inbox) => {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ repos: repoKey(repos), at: new Date().toISOString(), inbox }));
  } catch {
    // Not kept; the next load waits for GitHub as before.
  }
};

function RepoPicker({
  repos,
  ticked,
  onChange,
}: {
  repos: string[];
  ticked: string[];
  onChange: (ticked: string[]) => void;
}) {
  return (
    <div className="chips repo-picker" role="group" aria-label="Repos to list">
      <span className="chips-label">Repos</span>
      {repos.map((repo) => {
        const on = ticked.includes(repo);
        return (
          <button
            key={repo}
            aria-pressed={on}
            title={repo}
            onClick={() => onChange(on ? ticked.filter((each) => each !== repo) : [...ticked, repo])}
          >
            {on ? "✓ " : ""}
            {repo.split("/")[1] ?? repo}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Reviews no list above links, so every review stays one click away: a review of another repo, of a PR GitHub couldn't
 * read, or an older run. Before GitHub has answered (or when it can't), that is all of them.
 */
function OtherReviews({ names, all }: { names: string[]; all: boolean }) {
  if (names.length === 0) return null;
  return (
    <details className="past">
      <summary>
        {all ? "Reviews here" : "Other reviews"} · {names.length}
      </summary>
      <ReviewLinks names={names} />
    </details>
  );
}

function PastReviews({ inbox, reviews }: { inbox: Inbox; reviews: ReviewSummary[] }) {
  const past = pastReviews(inbox, reviews);
  if (past.length === 0) return null;
  // Two reviews of one PR (an older run beside the latest) would read as the same row, so those name themselves.
  const perPr = past.reduce(
    (counts, review) =>
      counts.set(`${review.repo}#${review.number}`, (counts.get(`${review.repo}#${review.number}`) ?? 0) + 1),
    new Map<string, number>(),
  );
  return (
    <details className="past">
      <summary>Past reviews · {past.length}</summary>
      <ul>
        {past.map((review) => (
          <li key={review.name}>
            <a href={reviewHref(review.name)}>
              <span className="pr-ref">
                {review.repo} #{review.number}
              </span>{" "}
              {review.title}
              {(perPr.get(`${review.repo}#${review.number}`) ?? 0) > 1 && (
                <span className="past-name"> ({review.name})</span>
              )}
            </a>
            <span className="past-state">
              {review.state}
              {review.closedAt && ` ${ago(review.closedAt)}`}
              {review.verdict && `, ${VERDICT_LABEL[review.verdict]}`}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * The reviewer's home page (INBOX-1): the open PRs of the repos ticked among this one and those nested in it (by
 * default only the reader's and those asking for their review), newest first, with its review's state and
 * the one thing to do next; then the reviews kept here whose PR has merged or closed. The data comes from the
 * reviewer's server, which asks GitHub (`api/inbox`, `host/host.ts`); the reviews come from it too (`api/reviews`).
 */
export function Home({ reviews, names }: { reviews: ReviewSummary[]; names: string[] }) {
  const [found, setFound] = useState<{ here: string | null; repos: string[] } | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [fresh, setFresh] = useState<Inbox | null>(null);
  // How many lists have come, so a row's live run starts again from each (`useRun`'s `since`).
  const [listed, setListed] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({ everything: false, author: null, bots: false });
  const [loads, setLoads] = useState(0);
  // Refresh keeps the list on screen while GitHub is asked again, so this is what says it is being redrawn.
  const [refreshing, setRefreshing] = useState(false);

  // The repos first, from disk alone, so nothing slow runs before the reader has picked. Asked again on Refresh only
  // while they never came, so a failed first ask isn't stuck on "Looking for repos". Guarded like the inbox below: a
  // Refresh during a slow scan starts a newer ask, and the older answer must not land after it (re-asking GitHub, or a
  // late failure shown over repos that did come).
  useEffect(() => {
    if (found !== null) return;
    let current = true;
    fetch(apiUrl("api/repos"))
      .then(async (response) => {
        const body = await response.text();
        if (!response.ok) throw new Error(body || `the server answered ${response.status}`);
        return JSON.parse(body) as { here: string | null; repos: string[] };
      })
      .then(
        (data) => {
          if (!current) return;
          setFound(data);
          setTicked(initialTicks(data.repos, savedTicks()));
        },
        (error: unknown) => {
          if (!current) return;
          setFailure(error instanceof Error ? error.message : String(error));
        },
      );
    return () => {
      current = false;
    };
  }, [found, loads]);

  const tick = (repos: string[]) => {
    setFresh(null);
    setRefreshing(false);
    setTicked(repos);
    saveTicks(mergeTicks(savedTicks(), found?.repos ?? [], repos));
  };

  useEffect(() => {
    if (found === null || ticked.length === 0) return;
    let current = true;
    const query = new URLSearchParams(ticked.map((repo) => ["repo", repo]));
    fetch(apiUrl(`api/inbox?${query}`))
      .then(async (response) => {
        const body = await response.text();
        if (!response.ok) throw new Error(body || `the server answered ${response.status}`);
        return inboxSchema.parse(JSON.parse(body));
      })
      .then(
        (data) => {
          if (!current) return;
          setFresh(data);
          setListed((count) => count + 1);
          setRefreshing(false);
          saveLastList(ticked, data);
        },
        (error: unknown) => {
          if (!current) return;
          setRefreshing(false);
          setFailure(error instanceof Error ? error.message : String(error));
        },
      );
    return () => {
      current = false;
    };
  }, [found, ticked, loads]);

  // The last list for these repos, shown at once while GitHub is asked again (INBOX-1.1).
  const last = useMemo(() => (found === null ? null : lastList(ticked)), [found, ticked]);
  const inbox = fresh ?? last?.inbox ?? null;
  const rows = useMemo(() => (inbox ? rowsOf(inbox, reviews) : []), [inbox, reviews]);
  const shown = filterRows(rows, filters);
  // Offered from the rows the Show choice leaves, so no chip narrows to nothing.
  const offered = filters.everything ? rows : rows.filter(involvesMe);
  const options = inbox ? filterOptions(offered, inbox.me) : { authors: [], bots: 0 };
  const needsYou = rows.filter((row) => row.needsYou).length;
  return (
    <main className="home">
      <header className="home-head">
        <h1>Pull requests</h1>
        {inbox && (
          <span className="home-count">{needsYou > 0 ? `${needsYou} waiting on you` : "no reviews requested"}</span>
        )}
        {!fresh && last && !failure && <span className="home-count">updating, as of {ago(last.at)}…</span>}
        {fresh && refreshing && !failure && <span className="home-count">updating…</span>}
        <button
          className="refresh"
          onClick={() => {
            // The list on screen stays until the new one comes (INBOX-1.1), rather than falling back to the copy
            // read from the browser at mount, which is older, or to nothing.
            setFailure(null);
            setRefreshing(true);
            setLoads((count) => count + 1);
          }}
        >
          Refresh
        </button>
      </header>
      {failure && (
        <p className="home-failure">
          Couldn't ask GitHub: {failure}.{" "}
          {/(auth|log ?in|401|ENOENT|not found: gh)/i.test(failure) ? (
            <>
              Is <code>gh</code> installed and signed in?
            </>
          ) : (
            "Refresh to try again."
          )}
        </p>
      )}
      {found && found.repos.length > 1 && <RepoPicker repos={found.repos} ticked={ticked} onChange={tick} />}
      {found && found.repos.length === 0 && <p className="home-empty">No GitHub repos found here.</p>}
      {found && found.repos.length > 0 && ticked.length === 0 && (
        <p className="home-empty">Tick a repo to list its pull requests.</p>
      )}
      {!inbox && !failure && (found === null || ticked.length > 0) && (
        <p className="home-loading">{found === null ? "Looking for repos…" : "Asking GitHub…"}</p>
      )}
      {inbox && (
        <>
          <div className="home-filters">
            <div className="chips" role="group" aria-label="Show">
              <span className="chips-label">Show</span>
              <button aria-pressed={!filters.everything} onClick={() => setFilters({ ...filters, everything: false })}>
                Yours and asked of you
              </button>
              <button aria-pressed={filters.everything} onClick={() => setFilters({ ...filters, everything: true })}>
                Everything
              </button>
            </div>
            <FilterChips
              label="Author"
              values={options.authors}
              chosen={filters.author}
              name={(author) => (author === inbox.me ? "me" : author)}
              onChoose={(author) => setFilters({ ...filters, author })}
            />
            {options.bots > 0 && filters.author === null && (
              <div className="chips">
                <span className="chips-label">Bots</span>
                <button aria-pressed={filters.bots} onClick={() => setFilters({ ...filters, bots: !filters.bots })}>
                  {filters.bots ? `Showing ${options.bots} from bots` : `${options.bots} from bots hidden`}
                </button>
              </div>
            )}
          </div>
          {shown.length === 0 ? (
            <p className="home-empty">{emptyNotice(rows, offered, options.bots, filters)}</p>
          ) : (
            <ul className="pr-list">
              {shown.map((row) => (
                <PrRow
                  key={`${row.pr.repo}#${row.pr.number}`}
                  row={row}
                  me={inbox.me}
                  here={inbox.here}
                  listed={listed}
                />
              ))}
            </ul>
          )}
          {inbox.more > 0 && (
            <p className="home-note">
              {inbox.more} older open {inbox.more === 1 ? "PR isn't" : "PRs aren't"} listed: only the newest 100 of a
              repo are, beside any of yours or asking for your review.
            </p>
          )}
          <PastReviews inbox={inbox} reviews={reviews} />
        </>
      )}
      <OtherReviews names={inbox ? otherReviews(names, rows, pastReviews(inbox, reviews)) : names} all={!inbox} />
    </main>
  );
}
