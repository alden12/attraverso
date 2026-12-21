/**
 * The reviewer's data, for the viewer's built-in Reviews page (VIEW-74.2.3): the reviews of runs started from the
 * primary plan's folder (`.attraverso/reviews/`), the PRs of its repo and the repos nested in it, the commits since a
 * review, and the reading log the page posts. Served under `/reviews/api/...`, where the page asks (`apiBase`).
 *
 * The routes are the reviewer's own (`host/host.ts` in its package), compiled in from its source as its app is
 * (`scripts/reviewerSource.ts`), so the two never answer one path differently. What is added here is the prefix and
 * `api/host`, which only a viewer answers: the plan the PR list links back to. The page itself is drawn by the
 * viewer, so nothing else under the prefix is answered.
 */
import { dirname, join } from "node:path";
import { reviewerHost, reviewsFolderOf } from "@reviewer-host/host.ts";
import type { ViewerExtension } from "./extensions";

export const REVIEWS_PREFIX = "/reviews";

/** The reviews under `plans[0]` (the primary plan), and its folder's repos. */
export function reviewsExtension({ plans }: { plans: string[] }): ViewerExtension {
  const plan = plans[0] ?? join(process.cwd(), "attraverso.yaml");
  // Named, never made: the viewer starting is no reason to put a folder in someone's repo, and this only reads.
  const host = reviewerHost({ local: reviewsFolderOf(plan), clone: dirname(plan) });

  const handle = async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${REVIEWS_PREFIX}/`)) return undefined;
    const inner = new URL(url.pathname.slice(REVIEWS_PREFIX.length) + url.search, url);
    if (inner.pathname === "/api/host") return Response.json({ plan: "/" });
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const stripped = new Request(inner, {
      method: request.method,
      headers: request.headers,
      ...(hasBody ? { body: request.body, duplex: "half" } : {}),
    } as RequestInit);
    return host(stripped);
  };

  return { prefix: REVIEWS_PREFIX, label: "reviews", handle };
}
