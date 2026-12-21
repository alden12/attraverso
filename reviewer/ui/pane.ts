/**
 * Where the app is drawn, and what follows from it for its links, its server and its writes.
 *
 * - **On its own** (the dev server, `serve`, the single-file build): a review is `?review=<name>` on this page, home is
 *   the page with no query, and the server's routes are relative to the page (`api/reviews`).
 * - **Built into attraverso's viewer** (`embed.tsx`, VIEW-74.2): the viewer's hash is the route, so every link is one
 *   the viewer makes (`#<project>/reviews/<name>`), and the server's routes are under the folder the viewer's host
 *   serves them from (`/reviews/`), since relative to the viewer's page they would land on the viewer's own `api/`.
 */

/** What a host page that draws the app decides for it (`embed.tsx`). */
export interface Embedding {
  /** The review shown, by name, or null for the home page: the host's route, which the URL's query is on its own. */
  review: string | null;
  /** A link to a review, or with null to the home page (the PR list). */
  hrefOf: (review: string | null) => string;
  /** Where the server's routes are, ending in a slash. */
  apiBase: string;
  /** The host's write token, which the reading log sends as the host's own writes do; null when it has none. */
  token: string | null;
  /** Draw the route again from fresh data: what a run's page does once its review is written. */
  reload: () => void;
}

let embedding: Embedding | null = null;

/** Drawn in a host page from now on, or (null) no longer. */
export const embedIn = (host: Embedding | null): void => {
  embedding = host;
};

/** Whether a host page draws the app, with its own way home (its sidebar). */
export const isEmbedded = (): boolean => embedding !== null;

/**
 * The attribute on the element the app's state is kept on: the scope's own wrapper on a page of its own, a wrapper
 * inside the scope built in. What the app marks about itself (inside the viewer, the toolbar hidden on scroll, the toolbar's height)
 * goes there as data attributes and custom properties, never on the document's root, which built in is the viewer's.
 */
export const FRAME = "data-reviewer-frame";

/**
 * The class every rule of the app's stylesheet sits under (styles.css), on the element the app is drawn in, so the app
 * and attraverso's viewer, whose stylesheets share token and class names, don't restyle each other.
 */
export const SCOPE = "reviewer-scope";

/** The app's frame, from any element drawn in it. */
export const frameOf = (element: Element | null): HTMLElement | null =>
  element?.closest<HTMLElement>(`[${FRAME}]`) ?? null;

/** One of the server's routes (`api/...`): relative to the page on its own, under the host's folder built in. */
export const apiUrl = (path: string): string => (embedding === null ? path : `${embedding.apiBase}${path}`);

/** The review the page shows, by name: the host's route built in, `?review=` on its own (none in Node). */
export const shownReview = (): string | null => {
  if (embedding !== null) return embedding.review;
  const search = (globalThis as { location?: { search: string } }).location?.search ?? "";
  return new URLSearchParams(search).get("review");
};

/** A review's link from the home page and the lists of reviews. */
export const reviewHref = (name: string): string =>
  embedding === null ? `?review=${encodeURIComponent(name)}` : embedding.hrefOf(name);

/** The home page's link, from a review's toolbar and a run's page: this page with no query on its own. */
export const homeHref = (): string =>
  embedding === null ? (globalThis.location?.pathname ?? "./") : embedding.hrefOf(null);

/** Load the page again: the whole page on its own, only the app's route built in, so the host stays as it is. */
export const reloadPage = (): void => (embedding === null ? window.location.reload() : embedding.reload());

/**
 * The viewer's write token, which the reviewer's writes (the reading log) need inside attraverso's viewer as core's own
 * do: the viewer hands it over. None on its own, where the standalone server and the dev server don't ask for one.
 */
export const writeToken = (): string | null => embedding?.token ?? null;

/**
 * Inside the viewer, a link to another site (a PR on GitHub) opens in a new tab, so the viewer the reader came from
 * stays where it was. Links within this app stay where they are. Listens on `within`, the app's own element, so the
 * viewer's links are left alone; returns how to stop.
 */
export function openOtherSitesInNewTab(within: Pick<Document, "addEventListener" | "removeEventListener">): () => void {
  const onClick = (event: Event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link !== null && new URL(link.href, window.location.href).origin !== window.location.origin) {
      link.target = "_blank";
      link.rel = "noopener";
    }
  };
  within.addEventListener("click", onClick);
  return () => within.removeEventListener("click", onClick);
}
