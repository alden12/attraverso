/**
 * What a host adds to the viewer (`DIST-3`).
 *
 * This package serves the viewer two ways, the dev server and the loopback host, and neither has accounts or
 * a way to bring a plan in from elsewhere. A hosted server has both, and they are its business rather than
 * the viewer's: so the viewer leaves named slots and the host fills them, through `mountViewer`. Each slot is
 * optional and absent means the control is absent - never a button onto a route nothing serves.
 */
import { createContext, useContext, type ComponentType } from "react";
import type { SessionProvider } from "./session";
import type { Plan, ProjectPlan } from "./store";

/** What a built-in page is drawn with (`ViewerPage`). */
export interface PageProps {
  /** Where in the page the viewer's hash says to be (`#<project>/<key>/<route>`), or null for its home. */
  route: string | null;
  /** The viewer's link to a route of the page, or with null to its home: a hash, so the browser's back works. */
  hrefOf: (route: string | null) => string;
  /** Where the page's server routes are, ending in a slash: the prefix the host serves the package under. */
  apiBase: string;
  /** The viewer's write token, for the page's own writes; null when the viewer was opened without one. */
  token: string | null;
  /** The viewer's colours. */
  theme: "dark";
}

/**
 * A page built into the viewer beside its views (VIEW-74.2): the reviewer's PRs, in the local viewer. Its tab shows
 * only when the host serves the page's package (it lists it at `/api/extensions`, under `/<key>`), since the page
 * is drawn here but its data comes from there.
 */
export interface ViewerPage {
  /** Its part of the hash (`#<project>/reviews/...`), and the path the host serves its package under (`/reviews`). */
  key: string;
  /** Its tab's caption. */
  label: string;
  Page: ComponentType<PageProps>;
}

/** The views roomy enough to be a page of their own, which a host can open beside each other (`pageType`, `openView`). */
export type TabView = "graph" | "calendar" | "board";

/** What a host's page is, short of the whole viewer: its side bar, or one view in a tab of its own. */
export type PageType = "side-bar" | TabView;

export interface ViewerExtensions {
  /** How this host signs people in. Absent: there is nobody to sign in, and requests go out bare. */
  session?: SessionProvider;
  /** Extra controls in the view dialog, under "Plan" (they were in the toolbar until the toolbar shrank to the
   *  title and the two view controls). `reload` refetches the plan after a write. */
  MenuActions?: ComponentType<{ plan: Plan; project: ProjectPlan | null; reload: () => void }>;
  /** Shown over an empty graph in place of the notice, when this host has a way to fill an empty plan. */
  EmptyPlan?: ComponentType<{ reload: () => void }>;
  /**
   * Whether this host pushes plan changes down `/api/changes` (`VIEW-7`). On unless a host says otherwise: both of
   * this package's hosts do. A host without the stream says so here rather than leaving the viewer to find out from
   * a 404, which would be one needless error in the console on every page load.
   */
  liveRefresh?: boolean;
  /**
   * Whether this host may serve the data a built-in page's tab needs (the reviewer's PRs), listed at `/api/extensions`.
   * On unless a host says otherwise: the loopback host serves it. A host that never does (the hosted server, the static
   * site) turns it off, so the viewer never asks for the list, rather than asking on every page load for a 404.
   */
  extensionTabs?: boolean;
  /**
   * How this host shows a view on a page of its own: VS Code opens each in an editor tab (`DIST-11.5`). Called with the
   * hash of an item to show there, or with none for the view as it was left.
   */
  openView?: (view: TabView, hash?: string) => void;
  /**
   * What this page is, when it is not the whole viewer. A side bar gets the phone's layout at any width, with Home and
   * Plan as its tabs (`Embedded.tsx`); a view's own tab has no menu, the project switcher and the settings floating
   * over the view instead.
   */
  pageType?: PageType;
  /**
   * Pages built in beside the views, each shown when the host serves its package (`ViewerPage`). Only the local entry
   * (`main.tsx`) fills it: the hosted viewer and the static site have neither the package nor anything to serve it.
   */
  pages?: ViewerPage[];
  /**
   * How this host says the plan changed, when it is not the `/api/changes` stream: called once with the viewer's
   * refresh, returning how to stop. The folder page on the Pages site (`DIST-9.1`) has no server to push, so it
   * checks the files itself and calls this. Given, it replaces the stream. `paused` says the host has stopped
   * looking for now (after long inactivity), which the viewer shows until the host says it has started again.
   */
  watch?: (changed: () => void, paused: (paused: boolean) => void) => () => void;
}

export const ExtensionsContext = createContext<ViewerExtensions>({});

export const useExtensions = (): ViewerExtensions => useContext(ExtensionsContext);
