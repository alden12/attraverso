/**
 * The reviewer's data, for the viewer's built-in Reviews page (VIEW-74.2.3): the reviews of runs started from the
 * primary plan's folder (`.attraverso/reviews/`), the PRs of its repo and the repos nested in it, the commits since a
 * review, and the reading log the page posts. Served under `/reviews/api/...`, where the page asks (`apiBase`).
 *
 * The routes are the reviewer's own (`host/host.ts` in its package), compiled in from its source as its app is
 * (`scripts/reviewerSource.ts`), so the two never answer one path differently, and mounted by its `mountedAt`, which
 * strips the prefix and adds `api/host` (the plan the PR list links back to) as the reviewer's own export does. The
 * page itself is drawn by the viewer, so nothing else under the prefix is answered.
 */
import { dirname, join } from "node:path";
import { mountedAt, reviewerHost, reviewsFolderOf } from "@reviewer-host/host.ts";
import type { ViewerExtension } from "./extensions";

export const REVIEWS_PREFIX = "/reviews";

/** The reviews under `plans[0]` (the primary plan), and its folder's repos. */
export function reviewsExtension({ plans }: { plans: string[] }): ViewerExtension {
  const plan = plans[0] ?? join(process.cwd(), "attraverso.yaml");
  // Named, never made: the viewer starting is no reason to put a folder in someone's repo, and this only reads.
  const host = reviewerHost({ local: reviewsFolderOf(plan), clone: dirname(plan) });

  return { prefix: REVIEWS_PREFIX, label: "reviews", handle: mountedAt(REVIEWS_PREFIX, host) };
}
