import { useEffect, useState } from "react";
import { apiUrl } from "./pane";
import { sinceSchema, type Since } from "../inbox/rows";
import { useReview } from "./context";

/** What the page knows of commits since the review: still asking, none, couldn't ask, or the ones found. */
export type SinceState =
  { kind: "checking" } | { kind: "current" } | { kind: "unknown"; why: string } | { kind: "found"; since: Since };

/** One question per review and page load, shared by the banner and the toolbar's badge. */
const asked = new Map<string, Promise<SinceState>>();

const ask = (query: URLSearchParams): Promise<SinceState> => {
  const key = query.toString();
  const known = asked.get(key);
  if (known !== undefined) return known;
  const answer = fetch(apiUrl(`api/since?${query}`))
    .then(async (response): Promise<SinceState> => {
      if (!response.ok) return { kind: "unknown", why: "couldn't check GitHub for newer commits" };
      const since = sinceSchema.parse(await response.json());
      return since.commits.length === 0 ? { kind: "current" } : { kind: "found", since };
    })
    // No server (the built file opened on its own) or no network: nobody to ask.
    .catch((): SinceState => ({ kind: "unknown", why: "can't check for newer commits from this copy of the review" }));
  asked.set(key, answer);
  return answer;
};

/**
 * Whether the PR has commits this review doesn't cover. The server asks GitHub (`api/since`, `pipeline/host.ts`); a
 * built file opened on its own has no one to ask, and a review that never recorded its head has nothing to compare,
 * so both say they couldn't check rather than guess.
 */
export function useSince(): SinceState {
  const { review } = useReview();
  const { repo, number, commit } = review.annotations.pr;
  const [state, setState] = useState<SinceState>(
    commit === undefined
      ? { kind: "unknown", why: "this review didn't record which commit it covers" }
      : { kind: "checking" },
  );
  useEffect(() => {
    if (commit === undefined) return;
    let current = true;
    void ask(new URLSearchParams({ repo, number: String(number), from: commit })).then(
      (answer) => current && setState(answer),
    );
    return () => {
      current = false;
    };
  }, [repo, number, commit]);
  return state;
}
