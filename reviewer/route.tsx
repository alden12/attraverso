import { StrictMode, type ReactNode } from "react";
import { reviewLibrary, sourceOf } from "./review/library";
import { loadReview } from "./review/model";
import { App } from "./ui/App";
import type { ReadingEvent } from "./ui/state";
import { Picker } from "./ui/Picker";
import { Home } from "./ui/Home";
import { RunInProgress, type RunState } from "./ui/RunInProgress";
import { clearReopened } from "./ui/useRun";
import { newestFirst, summaryOf, type ReviewSummary } from "./inbox/rows";
import { apiUrl, isEmbedded, writeToken } from "./ui/pane";

/**
 * Which page the app shows for a review asked for by name, or none (the home page): shared by the app on its own
 * (`main.tsx`, the name from `?review=`) and built into attraverso's viewer (`embed.tsx`, the name from the viewer's
 * hash), which asks again whenever its route changes.
 */

/** Where a page is drawn: a React root on its own, the embedded component's state built in. */
export interface Target {
  render: (page: ReactNode) => void;
}

/** JSON from the reviewer's server (`pipeline/host.ts`), or null when there is none. */
const ask = async (path: string): Promise<unknown> => {
  try {
    const response = await fetch(apiUrl(path));
    return response.ok ? ((await response.json()) as unknown) : null;
  } catch {
    return null;
  }
};

/** The window's title, when the app has the window to itself: built in, the tab is the viewer's. */
const titled = (title: string): void => {
  if (!isEmbedded()) document.title = title;
};

/**
 * Draw the page for `requested` into `target`. `bundled` is the committed reviews built into the app's own build, read
 * when there is no server; built into the viewer there always is one, and nothing is bundled.
 *
 * Every review there is comes from the server when there is one (DIST-2): this package's committed ones and the runs'
 * (`.attraverso/reviews/<name>/` beside the plan), read from disk on each call, so a review made after the page was
 * built shows. Without a server, the bundled ones, which are only this package's: a runs' folder belongs to whoever's
 * plan it is beside, and bundling it is DIST-1.3's to decide.
 */
export async function renderRoute(
  target: Target,
  requested: string | null,
  bundled: Record<string, unknown> = {},
): Promise<void> {
  const fromServer = await ask("api/reviews");
  const { served, files: source } = sourceOf(fromServer, bundled);
  const library = reviewLibrary(source);
  const chosen = library.choose(requested);
  const files = chosen === null ? null : library.filesOf(chosen);
  /** The chosen review's diff: asked for when served (the list carries no diffs, they are the bulk), else bundled. */
  const diffOf = async (): Promise<unknown> => {
    if (chosen === null || files === null) return null;
    return served ? ask(`api/diff/${encodeURIComponent(chosen)}`) : files.diff;
  };
  const diff = await diffOf();

  /** A run asked for by name that has no review yet: where it is, from the server (`api/run`). */
  const running =
    served && requested !== null && chosen === null
      ? ((await ask(`api/run/${encodeURIComponent(requested)}`)) as RunState | null)
      : null;

  /** What the home page needs of each review; one that doesn't parse is left off. */
  const summaries = (): ReviewSummary[] =>
    library.names.flatMap((name) => summaryOf(name, library.filesOf(name)?.annotations) ?? []);

  /** The reviews newest first, for the lists of them (`newestFirst`). */
  const ordered = (): string[] => newestFirst(library.names, summaries());

  if (running !== null && requested !== null) {
    titled(`${running.number === undefined ? requested : `#${running.number}`}: review in progress`);
    target.render(
      <StrictMode>
        <RunInProgress key={requested} name={requested} run={running} />
      </StrictMode>,
    );
  } else if (chosen !== null && files !== null && diff === null) {
    // The review is listed but its diff didn't come (gone since, or unreadable): say so, rather than showing the list as
    // though the link were wrong.
    titled("Review not loaded");
    target.render(
      <StrictMode>
        <p className="load-error">
          Couldn't load the diff for {chosen}. Its review is listed, so the diff may have been removed or be unreadable.
        </p>
      </StrictMode>,
    );
  } else if (files === null || diff === null) {
    // The home page asks GitHub through the server; without one, the page lists what is bundled.
    titled(served ? "Pull requests" : "Reviews");
    target.render(
      served ? (
        <StrictMode>
          <Home reviews={summaries()} names={ordered()} />
        </StrictMode>
      ) : (
        <Picker names={ordered()} />
      ),
    );
  } else {
    await showReview({ target, name: chosen!, annotations: files.annotations, diff, served, library });
  }
}

interface ShowReview {
  target: Target;
  name: string;
  annotations: unknown;
  diff: unknown;
  served: boolean;
  library: ReturnType<typeof reviewLibrary>;
}

/**
 * The chosen review, or, when it doesn't fit its diff, the run rebuilding it (a run between refetch and assemble), or
 * failing that a line saying it doesn't fit and why, rather than a thrown error and a blank page.
 */
async function showReview({ target, name, annotations, diff, served, library }: ShowReview): Promise<void> {
  const loaded = (() => {
    try {
      return { review: loadReview(diff, annotations), error: "" };
    } catch (error) {
      console.error(error);
      return { review: null, error: error instanceof Error ? error.message : String(error) };
    }
  })();
  if (loaded.review === null) {
    const run = served ? ((await ask(`api/run/${encodeURIComponent(name)}`)) as RunState | null) : null;
    titled(run === null ? "Review doesn't fit its diff" : "Review being rebuilt");
    target.render(
      <StrictMode>
        {run === null ? (
          <div className="load-error">
            <p>
              This review doesn't fit its diff
              {served && ", and no run is rebuilding it. If one has just started, reload once it finishes"}.
            </p>
            <pre>{loaded.error}</pre>
          </div>
        ) : (
          <RunInProgress key={name} name={name} run={run} />
        )}
      </StrictMode>,
    );
    return;
  }
  const { review } = loaded;
  // The review opened, so a reload the in-progress page made for it (`onOpen`) is spent: the next one gets its own.
  // Only here, once it has loaded: cleared before trying, a review that never loads (made by a newer pipeline, whose
  // schema this app doesn't know) reloaded the page forever rather than once.
  clearReopened(name);
  const token = writeToken();
  // What the reader opens and folds back, logged by the server beside a local review (KNOW-4).
  const record =
    served && library.isLocal(name)
      ? (event: ReadingEvent) =>
          // Inside attraverso's viewer a write takes its token; opened there with none (a link pasted in), the log
          // is refused, which costs only this reading log, so it is let go quietly.
          void fetch(apiUrl(`api/reading/${encodeURIComponent(name)}`), {
            method: "POST",
            headers: { "content-type": "application/json", ...(token ? { "x-apm-token": token } : {}) },
            body: JSON.stringify(event),
          })
      : undefined;
  titled(`#${review.annotations.pr.number} ${review.annotations.pr.title}`);
  // Back to the open PRs when served; without a server, to the list of reviews, which only exists with more than one.
  const home = served ? "Pull requests" : library.names.length > 1 ? "Reviews" : undefined;
  target.render(
    <StrictMode>
      {/* Keyed by name, so moving from one review to another starts the next one fresh, at its own place. */}
      <App key={name} review={review} {...(record ? { record } : {})} {...(home ? { home } : {})} />
    </StrictMode>,
  );
}
