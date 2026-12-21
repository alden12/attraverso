/**
 * The reviewer's data, for the viewer's built-in Reviews page (VIEW-74.2.3): the reviews of runs started from the
 * primary plan's folder (`.attraverso/reviews/`), the PRs of its repo and the repos nested in it, the commits since a
 * review, and the reading log the page posts. Served under `/reviews/api/...`, where the page asks (`apiBase`).
 *
 * The routes are the reviewer's own (`host/host.ts` in its package), compiled in from its source as its app is
 * (`scripts/reviewerSource.ts`), so the two never answer one path differently, and mounted by its `mountedAt`, which
 * strips the prefix as the reviewer's own export does. The page itself is drawn by the viewer, so nothing else under
 * the prefix is answered.
 */
import { dirname } from "node:path";
import { mountedAt, reviewerHost, reviewsFolderOf } from "@reviewer-host/host.ts";
import { homeStorePath } from "../serialise/store";
import type { ViewerExtension } from "./extensions";

export const REVIEWS_PREFIX = "/reviews";

/**
 * The Reviews page's data for the plans served, the first being the primary: none without a plan file to read reviews
 * beside (a store served from a database has none), and none for the home store, the fallback outside any repo, whose
 * folder holds no repos to list PRs from. So the tab shows only where a review can be made. It fell back to the
 * working folder before, which put the tab on every local viewer whether or not anything was there (Alden, 2026-12-21).
 */
export function reviewsExtensions(plans: readonly string[]): ViewerExtension[] {
  const plan = plans[0];
  return plan === undefined || plan === homeStorePath() ? [] : [reviewsExtension({ plan })];
}

/** The reviews under the primary plan's folder, and the repos in it. */
export function reviewsExtension({ plan }: { plan: string }): ViewerExtension {
  // Named, never made: the viewer starting is no reason to put a folder in someone's repo, and this only reads.
  const host = reviewerHost({ runs: reviewsFolderOf(plan), clone: dirname(plan) });

  return { prefix: REVIEWS_PREFIX, label: "reviews", handle: mountedAt(REVIEWS_PREFIX, host) };
}
