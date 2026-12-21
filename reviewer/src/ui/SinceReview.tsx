import type { ReactElement } from "react";
import { useSince, type SinceState } from "./useSince";

/** The toolbar's count of commits since the review, so they are seen from anywhere on the page. */
export function SinceBadge() {
  const since = useSince();
  if (since.kind !== "found") return null;
  const count = since.since.commits.length;
  return (
    // Scrolled to rather than followed: built into attraverso's viewer the hash is the viewer's route, which a jump
    // by `#since-review` would replace.
    <a
      className="since-badge"
      href="#since-review"
      title="Commits since this review, not reviewed"
      onClick={(event) => {
        event.preventDefault();
        document.getElementById("since-review")?.scrollIntoView();
      }}
    >
      +{count} {count === 1 ? "commit" : "commits"}
    </a>
  );
}

/**
 * The commits this review doesn't cover, at the top of its header: each one's short hash and subject, linked to it on
 * GitHub, so the reader can judge whether it is worth another round. Says so while it is still checking, faintly when
 * the review is up to date, and when it couldn't check, so a reader never takes silence for "nothing new".
 */
export function SinceReview() {
  const since = useSince();
  const states: Record<Exclude<SinceState["kind"], "found">, () => ReactElement> = {
    checking: () => (
      <div className="since-review quiet" id="since-review">
        <span className="spinner" aria-hidden="true" /> Checking for commits since this review…
      </div>
    ),
    current: () => (
      <div className="since-review quiet" id="since-review">
        Up to date: no commits since this review.
      </div>
    ),
    unknown: () => (
      <div className="since-review quiet" id="since-review">
        {since.kind === "unknown" ? `Not checked: ${since.why}.` : ""}
      </div>
    ),
  };
  if (since.kind !== "found") return states[since.kind]();
  const count = since.since.commits.length;
  return (
    <div className="since-review" id="since-review">
      <strong>
        {count} {count === 1 ? "commit" : "commits"} since this review, not reviewed:
      </strong>
      <ul>
        {since.since.commits.map((each) => (
          <li key={each.sha}>
            <a href={each.url}>
              <code>{each.sha.slice(0, 7)}</code>
            </a>{" "}
            {each.subject}
            {each.merged !== undefined && (
              <span className="merged">
                {" "}
                (brought in {each.merged} {each.merged === 1 ? "commit" : "commits"})
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
