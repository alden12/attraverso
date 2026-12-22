import { Fragment } from "react";
import { useCopy } from "./useCopy";
import type { Fixed, Severity } from "../review/schema";
import { anchorLanguage, reReviewPrompt, useReview, VERDICT_LABEL } from "./context";
import { Decision } from "./Decision";
import { SinceReview } from "./SinceReview";
import { ViewSwitches } from "./Toolbar";
import { SeverityPill } from "./Finding";
import { Prose } from "./Prose";
import { commentId } from "./state";
import { prUrl } from "../review/prRef";

/** A command to run, or a prompt to give Claude, with a button to copy it. */
function CopyCommand({ label, command }: { label: string; command: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="try">
      <span className="label">{label}</span>
      <code>{command}</code>
      <button onClick={() => copy(command)}>{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}

/**
 * One thing fixed while reviewing: what the finding said and what was done, each with its code names drawn as code.
 * A fixed finding is listed rather than anchored (its lines may be gone by the re-fetch), so its prose is about no one
 * file and takes no language.
 */
export function FixedItem({ item }: { item: Fixed }) {
  return (
    <li>
      <b>
        <Prose text={item.title} language={null} />
      </b>
      {item.detail && (
        <>
          {" "}
          <Prose text={item.detail} language={null} className="fixed-detail" />
        </>
      )}
      {item.commit && <span className="mono fixed-detail"> {item.commit.slice(0, 7)}</span>}
    </li>
  );
}

/** The PR at a glance: what it's for, the verdict, and everything that needs the reader (INTENT-1). */
export function PrHeader() {
  const { review, dispatch } = useReview();
  const { pr, verdict, comments, tests, decisions, fixed, planned } = review.annotations;
  const unanchored = decisions.filter((decision) => review.commentAnchors[decision.id] === undefined);
  const counts = comments.reduce<Partial<Record<Severity, number>>>(
    (tally, comment) => ({ ...tally, [comment.kind]: (tally[comment.kind] ?? 0) + 1 }),
    {},
  );
  const jumpToComment = (id: string) => {
    const anchor = review.commentAnchors[id];
    if (anchor)
      dispatch({ type: "reveal", path: anchor.path, hunkIndex: anchor.hunkIndex, target: commentId(id), centre: true });
  };
  return (
    <section className="pr">
      <h1>
        {pr.title} {/* To the PR itself, so its number is a click away rather than found elsewhere (VIEW-74.2.2). */}
        <a className="pr-number" href={prUrl(pr.repo, pr.number)} title="Open the PR on GitHub">
          #{pr.number}
        </a>
      </h1>
      <div className="meta">
        <span>
          Merges <span className="branch">{pr.head}</span> into <span className="branch">{pr.base}</span>
        </span>
        <span>{pr.files} files</span>
        {pr.coveredFrom && (
          <span className="covered" title="This pass was asked to review only the commits after the first one named">
            reviews only{" "}
            <code>
              {pr.coveredFrom.slice(0, 7)}..{(pr.commit ?? "head").slice(0, 7)}
            </code>
          </span>
        )}
      </div>
      <SinceReview />
      <div className="gist-row">
        <Prose text={pr.gist} language={null} className="gist" />
        <span className="pill verdict" data-verdict={verdict}>
          {VERDICT_LABEL[verdict]}
        </span>
        {decisions.length > 0 && (
          <span className="pill decision">
            {decisions.length} decision{decisions.length > 1 ? "s" : ""} for you
          </span>
        )}
        {Object.entries(counts).map(([kind, count]) => (
          <span key={kind} className={`pill ${kind}`}>
            {count} {kind}
            {count > 1 ? "s" : ""}
          </span>
        ))}
        {tests.gaps.length > 0 && <span className="pill gap">{tests.gaps.length} untested</span>}
      </div>
      <ul className="comments-list">
        {decisions.map((decision) => (
          <li key={decision.id}>
            <button onClick={() => jumpToComment(decision.id)}>
              <span className="pill decision">decision</span>
              <Prose
                text={decision.title}
                language={anchorLanguage(review, decision.id)}
                className="t"
                followable={false}
              />
            </button>
          </li>
        ))}
        {comments.map((comment) => (
          <li key={comment.id}>
            <button onClick={() => jumpToComment(comment.id)}>
              <SeverityPill kind={comment.kind} />
              <Prose
                text={comment.title}
                language={anchorLanguage(review, comment.id)}
                className="t"
                followable={false}
              />
            </button>
          </li>
        ))}
        {tests.gaps.length > 0 && (
          <li>
            <button
              onClick={() => dispatch({ type: "reveal", path: "", hunkIndex: null, target: "G-tests", centre: false })}
            >
              <SeverityPill kind="gap" />
              {/* One Prose per title, so a stray backtick in one can't pair with the next title's. */}
              <span className="t">
                {tests.gaps.map((gap, index) => (
                  <Fragment key={index}>
                    {index > 0 && " · "}
                    <Prose text={gap.title.replace(/^\.\.\./, "")} language={null} followable={false} />
                  </Fragment>
                ))}
              </span>
            </button>
          </li>
        )}
      </ul>
      {unanchored.map((decision) => (
        <div key={decision.id} id={commentId(decision.id)}>
          <Decision decision={decision} />
        </div>
      ))}
      {fixed.length > 0 && (
        // Fixed rather than asked about: a finding with a clear direction is just done, and listed open so it is seen.
        <details className="fixed" open>
          <summary>
            <span className="pill fixed">fixed</span> {fixed.length} thing{fixed.length > 1 ? "s" : ""} fixed while
            reviewing
          </summary>
          <ul>
            {fixed.map((item) => (
              <FixedItem key={item.title} item={item} />
            ))}
          </ul>
        </details>
      )}
      {planned.length > 0 && (
        // Already on the plan's Next list: captured and known, so only listed (CHECK-12).
        <details className="fixed">
          <summary>
            <span className="pill planned">planned</span> {planned.length} already on Next
          </summary>
          <ul>
            {planned.map((item) => (
              <li key={item.title}>
                <b>{item.title}</b> <span className="mono fixed-detail">{item.item}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {pr.notReReviewed && pr.notReReviewed.length > 0 && (
        <p className="not-rereviewed">
          {pr.notReReviewed.length === 1
            ? "1 commit after the review wasn't"
            : `${pr.notReReviewed.length} commits after the review weren't`}{" "}
          reviewed again: <span className="mono">{pr.notReReviewed.join(", ")}</span>.
        </p>
      )}
      {/* What the reader rarely needs once set: tucked away, out of the way of what the review found. */}
      <details className="view-settings">
        <summary>View and commands</summary>
        <ViewSwitches />
        <CopyCommand label="Try it:" command={pr.tryIt} />
        {pr.notReReviewed && pr.notReReviewed.length > 0 && (
          <CopyCommand label="Ask Claude to re-review them:" command={reReviewPrompt()} />
        )}
      </details>
    </section>
  );
}
