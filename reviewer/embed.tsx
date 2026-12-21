import { useEffect, useRef, useState, type ReactNode } from "react";
import { renderRoute } from "./route";
import { embedIn, FRAME, openOtherSitesInNewTab, SCOPE } from "./ui/pane";
// Every rule under `SCOPE` (styles.css), so it styles this app alone.
import "./ui/styles.css";

/**
 * The reviewer as a page of attraverso's viewer (VIEW-74.2): what the viewer's local build imports, from this package's
 * source, and draws in its main area beside the graph, calendar and board, with its sidebar and pane still there. One
 * page with one address bar: the viewer's hash is the route (`#<project>/reviews/<name>`), every link here is one the
 * viewer makes, and the browser's back moves between reviews and views alike.
 *
 * The page scrolls the window, as it does on its own, so the viewer lets the window scroll while it is shown. A review
 * keeps its place across leaving and coming back the way it does across a reload (`viewedStore`), so the viewer
 * unmounts it rather than hiding it.
 */
export interface ReviewsPageProps {
  /** The review to show, by name, or null for the PR list. */
  route: string | null;
  /** The viewer's link to a route: to a review, or with null to the PR list. Kept the same function while the route's
   *  place in the viewer is, since a new one draws the route again. */
  hrefOf: (route: string | null) => string;
  /** Where the reviewer's server routes are, ending in a slash (`/reviews/`). */
  apiBase: string;
  /** The viewer's write token, for the reading log; null when it has none. */
  token: string | null;
  /** The viewer's colours; the reader's system setting when absent. */
  theme?: "light" | "dark";
}

export function ReviewsPage({ route, hrefOf, apiBase, token, theme }: ReviewsPageProps) {
  const [page, setPage] = useState<ReactNode>(null);
  // Bumped by a run's page once its review is written: the route drawn again from fresh data, rather than a reload.
  const [loads, setLoads] = useState(0);
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    embedIn({ review: route, hrefOf, apiBase, token, reload: () => setLoads((n) => n + 1) });
    let current = true;
    void renderRoute(
      {
        render: (next) => {
          if (!current) return;
          // A new route starts at the top, as a page of its own does; a review then goes back to its own place.
          window.scrollTo({ top: 0, behavior: "instant" });
          setPage(next);
        },
      },
      route,
    );
    return () => {
      current = false;
    };
  }, [route, hrefOf, apiBase, token, loads]);

  useEffect(() => {
    const stop = openOtherSitesInNewTab(element.current ?? document);
    return () => {
      embedIn(null);
      stop();
    };
  }, []);

  return (
    // The scope (every rule of the app's stylesheet sits under it), and inside it the frame the app
    // keeps its state on (`FRAME`), so a rule like `[data-in-viewer] .page` scopes as an ordinary descendant.
    <div ref={element} className={SCOPE} {...(theme ? { "data-theme": theme } : {})}>
      <div {...{ [FRAME]: "" }} data-in-viewer="">
        {page}
      </div>
    </div>
  );
}
