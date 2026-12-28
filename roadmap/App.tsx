import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod/mini";
import { readStoredText, writeStoredText } from "./stored";
import { UpdateToast } from "./UpdateToast";
import {
  ReactFlow,
  Background,
  ControlButton,
  Controls,
  MiniMap,
  useNodesState,
  useEdgesState,
  applyNodeChanges,
  type NodeMouseHandler,
  type EdgeMouseHandler,
  type NodeChange,
  type XYPosition,
  type Edge,
  type ReactFlowInstance,
} from "@xyflow/react";
import { Copyright } from "./Copyright";
import { Attachments } from "./Attachments";
import { Metrics } from "./Metrics";
// The plan is fetched at runtime and handed in by `main.tsx` (VIEW-11), so this component renders whichever
// store was served to it rather than one baked into the bundle, and whichever project of it the URL asked
// for (VIEW-4).
import { canWrite, emptyViewNotice, saveLayout, setInNext, type Plan, type Selection } from "./store";
import { useExtensions, type ViewerPage } from "./extensions";
import { areaOf, areasOf, parentRef, STATUSES, type Status, splitScope } from "../scripts/tickets";
import { areaColours, areaIdFor, areaOfId, boundsOf, buildGraph, buildEdges, EDGE_LIT, EDGE_REST, elsewhereProjectOf, endOnBoxes, filteredOut, foreignBoxIdFor, isAreaId, isElsewhere, memoryOf, nestedEdges, overviewIdFor, remembered, type ColourMode, type LayoutMemory, type NestedPlan, type RoadmapNode } from "./graph";
import { ItemNodeView } from "./ItemNode";
import { AreaGroupNode, AreaOverviewNode } from "./AreaGroupNode";
import { TicketGroupNode } from "./TicketGroupNode";
import { GhostNodeView } from "./GhostNode";
import { PlanFrameView } from "./PlanFrame";
import { loadMemory, saveMemory, loadSizes, saveSizes, clearLayout, type BoxSize } from "./positions";
import { StatusPicker } from "./StatusPicker";
import type { RoadmapItem } from "../scripts/tickets";
import { Calendar, type CalendarEntry } from "./Calendar";
import { spanBy, type CalendarDates } from "./calendarDates";
import type { BoardGroup } from "./Board";
import { Logo } from "./Logo";
import { Search } from "./Search";
import { depsNamedFrom, ItemList, membersOf, ProgressByRef } from "./ItemList";
import type { Missing } from "./ItemRow";
import { ProjectMenu, useShownNested } from "./ProjectMenu";
import { fetchHostTabs, fetchItem, pageHash, writeToken, type HostTab, type ItemDetail, type PageRoute, type SearchHit } from "./store";
import { ReferencedBody } from "./References";
import { Comments } from "./Comments";
import { AreaPane } from "./AreaPane";
import { ZoomFade } from "./ZoomFade";
import { PanFromEdges } from "./PanFromEdges";
import { picturesOf, sizeOf } from "./picture";
import { Board } from "./Board";
import { NextPane } from "./NextPane";
import { PlanTree } from "./PlanTree";
import { clearPlace, leavePlace, readPlace, type TreePlace } from "./planPlace";
import { nextBoard } from "../scripts/nextBoard";
import { StatusIcon } from "./StatusIcon";
import { useNarrow } from "./pageWidth";

const nodeTypes = { item: ItemNodeView, area: AreaGroupNode, ticket: TicketGroupNode, ghost: GhostNodeView, overview: AreaOverviewNode, frame: PlanFrameView };
const STATUS_KEYS = Object.keys(STATUSES) as Status[];
const COLOUR_MODES: ColourMode[] = ["status", "area"];
const GRID = 20; // drag/resize snap grid, aligned to the background dots
/** Shared so `Attachments` sees the same reference between renders: a fresh `[]` each time would retrigger
 *  the effect that resets the panel, clearing an upload the instant it succeeded. */
const EMPTY: never[] = [];

/** With no project selected the toolbar still renders (that is where the switcher lives) over an empty graph.
 *  A module-level constant, so the memos below see a stable reference rather than a new array each render. */
const NO_ITEMS: RoadmapItem[] = [];
const NO_REFS: string[] = [];


/** A label in sentence case: buttons say "Expand all", where a value they are built from is lower case. */
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

type View = "graph" | "calendar" | "board" | "plan";
const VIEWS: View[] = ["graph", "calendar", "board", "plan"];

/** Toolbar icons, drawn inline in `currentColor` so they follow the theme and need no asset or icon library. */
const icon = (paths: React.ReactNode) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths}
  </svg>
);
const CalendarIcon = () => icon(<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>);
// Three columns of cards, the shape of the board.
const BoardIcon = () => icon(<><rect x="2.5" y="4" width="5" height="16" rx="1.5" /><rect x="9.5" y="4" width="5" height="10" rx="1.5" /><rect x="16.5" y="4" width="5" height="13" rx="1.5" /></>);
// A box with two branching off it: a tree.
const PlanIcon = () => icon(<><rect x="2" y="2" width="10" height="4.5" rx="1.5" /><rect x="12" y="9.75" width="10" height="4.5" rx="1.5" /><rect x="12" y="17.5" width="10" height="4.5" rx="1.5" /><path d="M6 6.5v13.25h6M6 12h6" /></>);
const VIEW_ICONS: Record<View, () => React.JSX.Element> = { graph: () => <GraphIcon />, calendar: () => <CalendarIcon />, board: () => <BoardIcon />, plan: () => <PlanIcon /> };
const GraphIcon = () => icon(<><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="8" r="2.5" /><circle cx="9" cy="18" r="2.5" /><path d="M8.3 7.2l7.4 0.6M7 8.4l1.6 7.2" /></>);
/** No built-in pages, from a host that adds none: one array, so a hook's dependency on it holds still. */
const NO_PAGES: readonly ViewerPage[] = [];
// Two branches meeting: the usual sign for a pull request.
const HostTabIcon = () => icon(<><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="19" r="2" /><path d="M6 7v10M18 17V10a3 3 0 0 0-3-3h-4M13 5l-2 2 2 2" /></>);
// A framed list of three rows, a small cell and a long one each, like Material's "view list": the agreed order.
const NextIcon = () => icon(<><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M8.5 4v16M3 9.33h18M3 14.67h18" /></>);
// A cog: every setting, at the sidebar's foot. Feather's "settings" icon (MIT).
const GearIcon = () =>
  icon(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>,
  );
const SearchIcon = () => icon(<><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>);
// Four arrows out from the middle: the usual sign for "move".
const MoveIcon = () =>
  icon(<><path d="M12 3v18M3 12h18" /><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" /></>);
/**
 * The version this viewer was built from, set by `roadmap/vite.config.ts`. Shown at the foot of the settings, because an old
 * `npx attraverso viewer` still running on a port looks exactly like a new install that failed (it did, at work: a
 * 0.9.0 viewer was serving with no PRs tab). Null from a host whose build doesn't set it (the site, the hosted viewer).
 */
// Declared here rather than in `vite-env.d.ts`: the hosted viewer's build compiles this file with its own types.
declare const __ATTRAVERSO_VERSION__: string | undefined;
const VIEWER_VERSION: string | null = typeof __ATTRAVERSO_VERSION__ === "string" ? __ATTRAVERSO_VERSION__ : null;
/** What the pane's list slot can hold: the agreed order, the search, or the view settings. Listed as values so the
 *  kept pane's read (`LIST_KEY`) checks against the same set, and a kind added here survives a reload. */
const LIST_KINDS = ["next", "search", "view"] as const;
type ListKind = (typeof LIST_KINDS)[number];

// Three dots stacked: the usual "more" menu.
const MoreIcon = () => icon(<><circle cx="12" cy="5" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="12" cy="19" r="1.4" /></>);
// A circular arrow: start again.
const ResetIcon = () => icon(<><path d="M4 12a8 8 0 1 0 2.3-5.6" /><path d="M4 4v4h4" /></>);
const MapIcon = () => icon(<><path d="M9 4l-6 2v14l6-2 6 2 6-2V4l-6 2-6-2z" /><path d="M9 4v14M15 6v14" /></>);

/**
 * A per-viewer preference that outlives a remount (`CAL-3`). Switching project remounts `App`, which resets
 * all of its state by design; which view you were in and whether the calendar spans every project are not
 * per-project choices, so they would otherwise reset every time you switched. Wrapped, because storage can be
 * unavailable, and a preference is not worth an error over.
 */
function usePreference<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => readStoredText(key, z.enum(allowed), fallback));
  const set = useCallback(
    (next: T) => {
      setValue(next);
      writeStoredText(key, next);
    },
    [key],
  );
  return [value, set];
}

/** A planned date (`CAL-1`) as a reader says it, "Mon 2 Nov 2026". Formatted in UTC because the date is a day,
 *  not an instant: in local time, midnight UTC is still the previous evening for anyone west of Greenwich. */
const fmtDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** When something happened, "2 Dec 2026, 14:05", in the reader's own time zone, as it is an instant rather than a day. */
const fmtInstant = (at: string): string =>
  new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Where an item was opened from, for its pane's back arrow (`cameFrom`). */
type CameFrom = "next" | "search" | { area: string } | { nextOf: string };
const cameFromLabel = (from: CameFrom) =>
  typeof from === "string" ? (from === "next" ? "Next" : "Search") : "area" in from ? from.area : `Next in ${from.nextOf}`;

/**
 * What crosses a project switch, which remounts the viewer with nothing of the last one's state (`mount.tsx`): an item
 * opened from a Next lane's row in another project, so its pane offers the way back to that project's Next (Alden,
 * 2026-12-22: it had none, and the Next button there opens that project's own list), and, going back, that project's
 * Next to open on arriving; or another project's area, opened from the Plan tab. This tab's only, and read once, so a reload or a later switch finds nothing.
 */
const HANDOVER = "attraverso.handover";
const HandoverSchema = z.union([
  z.object({ kind: z.literal("opened"), at: z.string(), from: z.string() }),
  z.object({ kind: z.literal("next"), at: z.string() }),
  z.object({ kind: z.literal("area"), at: z.string(), area: z.string() }),
]);
type Handover = z.infer<typeof HandoverSchema>;
/** The hand-over left for this mount, if any. Parsed, since storage is outside the process. Read without clearing it,
 *  since React may call an initialiser twice; the mount clears it in an effect. */
function readHandover(): Handover | null {
  try {
    const raw = sessionStorage.getItem(HANDOVER);
    if (raw === null) return null;
    const parsed = HandoverSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function App({
  plan,
  selection,
  focus,
  page,
  reload,
}: {
  plan: Plan;
  selection: Selection;
  focus: string | null;
  /** The built-in page the hash names, and where in it (`pageRouteOf`); null for a view. */
  page: PageRoute | null;
  reload: () => void;
}) {
  const project = selection.project;
  const { MenuActions, EmptyPlan } = useExtensions();
  // Manual layout is stored per project, since a node id is a ticket ref and those repeat across projects.
  const scope = project?.key ?? "";
  const items = project?.items ?? NO_ITEMS; // fetched once and held in state above, so the reference is stable
  const areas = useMemo(() => areasOf(items), [items]);
  const colours = useMemo(() => areaColours(areas, project?.areaOrder), [areas, project?.areaOrder]);
  // Every loaded plan's area colours, so a push's member from a nested plan (`key:REF`) is drawn in its own area's
  // colour on Next, as it is on that plan's graph. Worked out the same way, from that plan's areas and order.
  const coloursByProject = useMemo(
    () => new Map(plan.projects.map((p) => [p.key, p.key === project?.key ? colours : areaColours(areasOf(p.items), p.areaOrder)])),
    [plan.projects, project?.key, colours],
  );
  const nextColourOf = useCallback(
    (ref: string): string | undefined => {
      const scope = splitScope(ref);
      return scope === null ? colours[areaOf(ref)] : coloursByProject.get(scope.project)?.[areaOf(scope.ref)];
    },
    [colours, coloursByProject],
  );
  /** An area's own name (PROJ-3), where the plan gives it one other than its key. */
  const areaName = (area: string): string | null => {
    const name = project?.areaInfo[area]?.name;
    return name === undefined || name === area ? null : name;
  };

  const [hiddenAreas, setHiddenAreas] = useState<Set<string>>(new Set());
  // Every status is shown at first, done included (`VIEW-79.1`): hiding finished work by default made a plan that
  // had been running a while look emptier than it is, and the map read differently from the plan it draws. One
  // click in the view settings hides it. Kept over a switch made from the Plan tab, whose tree they filter.
  const [hiddenStatuses, setHiddenStatuses] = useState<Set<Status>>(() => new Set<Status>(readPlace(project?.key)?.hidden));
  useEffect(clearPlace, []);
  // Mention links (`CTX-18.1`), off by default: a well-written plan names a lot, and drawing them lags a large plan.
  const [showMentions, setShowMentions] = useState(false);
  const [colourMode, setColourMode] = useState<ColourMode>("area");
  // The phone's settings dialog (VIEW-37, VIEW-56, VIEW-73): what is shown, then what is set rarely (the colouring and
  // whatever the host adds). A wide screen has the same in the right-hand pane instead.
  const [menu, setMenu] = useState<"view" | null>(null);
  const settingsOpen = menu === "view";
  // The next list and the search box, in the right-hand pane with everything else you open over the graph, so the
  // canvas is left to the graph. The pane holds one thing at a time (VIEW-30): an item, an area, or one of
  // these. A first visit starts with the graph alone and the pane closed: it started open on a wide screen until
  // 2026-12-01, which cost the map a third of its width on every load for a list that is one click away. After that
  // it opens as it was left in this browser (`LIST_KEY`), so a refresh keeps Next open (Alden, 2026-12-22); the URL
  // could carry it once the viewer routes (VIEW-83). It is the same on every view and over every page: the board kept
  // Next off it, its first lane being the agreed order too, until the pane's tiles came to show more than that lane
  // (members, progress, done counts) and closing it is one click (Alden, 2026-12-24).
  const [handover] = useState(readHandover);
  useEffect(() => sessionStorage.removeItem(HANDOVER), []);
  const [listShown, setListShown] = useState<ListKind | null>(() => {
    if (handover?.kind === "next" && handover.at === selection.project?.key) return "next";
    const kept = readStoredText(LIST_KEY, z.enum([...LIST_KINDS, "none"]), "none");
    return kept === "none" ? null : kept;
  });
  useEffect(() => writeStoredText(LIST_KEY, listShown ?? "none"), [listShown]);
  const [searchQuery, setSearchQuery] = useState("");
  // Where an item was opened from, so its pane can offer the way back: the list, the search as it was left, the
  // area, or another project's Next (a lane's `key:REF` row, which switched project to open it). Opening it from the
  // graph itself leaves nothing to go back to.
  const [cameFrom, setCameFrom] = useState<CameFrom | null>(() =>
    handover?.kind === "opened" && handover.at === `${selection.project?.key}/${focus}` ? { nextOf: handover.from } : null,
  );
  // The search box (VIEW-25). `/` or Cmd/Ctrl+K opens it from anywhere but a text field, which is where those
  // keys are text.
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target !== null && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      const shortcut = (event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing);
      if (!shortcut || (typing && event.key === "/")) return;
      event.preventDefault();
      openList("search");
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, []);
  useEffect(() => {
    if (menu === null) return;
    const close = (event: KeyboardEvent) => event.key === "Escape" && setMenu(null);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);
  // **Nothing moves outside move mode** (VIEW-54). VIEW-41 let the selected card or box move, but selecting an
  // area to read it is exactly what made it draggable, so a group still moved by accident. A mode is one rule with
  // a visible state. Off on every load rather than remembered: left on from last week, it is the accident again.
  const [moving, setMoving] = useState(false);
  // The reset button's "are you sure?": a small popover beside it rather than a browser dialog, since it is
  // one click from the canvas and forgets every position. Escape or a click anywhere else declines.
  const [confirmingReset, setConfirmingReset] = useState(false);
  useEffect(() => {
    if (!confirmingReset) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !(event.target as Element | null)?.closest(".reset-confirm, .reset-control")) setConfirmingReset(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", close);
    };
  }, [confirmingReset]);
  // An item the board should scroll to and open the lane of (VIEW-46): set by a search hit or a jump-list row, and
  // a fresh object each time so picking the same item twice still scrolls back to it.
  const [reveal, setReveal] = useState<{ ref: string; nonce: number } | null>(null);
  // Seeded from the URL (`#apm/CAL-1`), which is how the calendar opens another project's item: it switches
  // project, which remounts this, so the item has to arrive with the new mount.
  const [selectedId, setSelectedId] = useState<string | null>(focus);
  // An area in the pane (VIEW-49), by key: the second thing it can hold, under the same one-at-a-time rule.
  const [areaShown, setAreaShown] = useState<string | null>(
    handover?.kind === "area" && handover.at === selection.project?.key ? handover.area : null,
  );
  const openArea = useCallback((area: string) => {
    setSelectedId(null);
    setListShown(null);
    setAreaShown(area);
  }, []);
  function openList(kind: ListKind) {
    setSelectedId(null);
    setAreaShown(null);
    setListShown(kind);
  }
  /** Back from an item to where it was opened from. */
  const goBack = (from: CameFrom) => {
    setCameFrom(null);
    if (typeof from === "string") openList(from);
    else if ("area" in from) openArea(from.area);
    else {
      // Back across the switch: that project's viewer mounts afresh, so it is told to open its Next.
      sessionStorage.setItem(HANDOVER, JSON.stringify({ kind: "next", at: from.nextOf } satisfies Handover));
      window.location.hash = encodeURIComponent(from.nextOf);
    }
  };
  useEffect(() => {
    if (selectedId === null) return;
    setAreaShown(null);
    setListShown(null);
  }, [selectedId]);
  // Collapsed areas (VIEW-34): each is a summary box until opened, and the map closes up around it through the
  // same re-layout from memory a filter uses. Open by default, so the map is the whole plan until you fold
  // something away.
  const [collapsedAreas, setCollapsedAreas] = useState<Set<string>>(new Set());
  // Zoomed far enough out that each area draws a picture of its cards in place of the cards (`VIEW-78`), set by
  // `ZoomFade` only when it changes.
  const [far, setFar] = useState(false);
  const expandArea = useCallback((area: string) => {
    setCollapsedAreas((collapsed) => {
      if (!collapsed.has(area)) return collapsed;
      const next = new Set(collapsed);
      next.delete(area);
      return next;
    });
  }, []);
  // Selecting an item, from the next list or a link, opens its area: a selection inside a summary box would show
  // nothing selected.
  useEffect(() => {
    const area = selectedId?.split("-")[0];
    if (area !== undefined) expandArea(area);
  }, [selectedId, expandArea]);
  useEffect(() => setSelectedId(focus), [focus]);
  const [view, setViewShown] = usePreference<View>("attraverso.view", "graph", VIEWS);
  // Which of the built-in pages (a reviewer's PRs, `extensions.ts`) this host serves the data of, from its list of
  // packages; none where there are none, or no pages to look for.
  const { extensionTabs = true, pages = NO_PAGES } = useExtensions();
  const [hostTabs, setHostTabs] = useState<HostTab[] | null>(null);
  useEffect(() => {
    if (extensionTabs && pages.length > 0) void fetchHostTabs().then(setHostTabs);
    else setHostTabs([]);
  }, [extensionTabs, pages.length]);
  const pageTabs = pages.filter((each) => (hostTabs ?? []).some((tab) => tab.path.replace(/\/$/, "") === `/${each.key}`));
  // The page filling the main area in place of the view (VIEW-74.2): the one the hash names (`#<project>/reviews/...`),
  // so a link to it opens it, and the browser's back moves between a page's routes and the views alike. Unmounted
  // while a view shows; a review keeps its own place, as it does across a reload. Only a page this host serves the
  // data of: a link to one opened on a host without it (a bookmark, a link from another machine) would draw an empty
  // page over a hidden view, so the view shows until the host's list is in, and then the hash drops the page.
  const shownPage = page === null ? undefined : pageTabs.find((each) => each.key === page.key);
  const shownPageKey = shownPage?.key ?? null;
  const projectKey = project?.key ?? "";
  const unservedPage = hostTabs !== null && page !== null && shownPage === undefined && projectKey !== "";
  useEffect(() => {
    // Replaced rather than pushed, so the browser's back does not return to the page that could not show.
    if (unservedPage) window.location.replace(`#${encodeURIComponent(projectKey)}`);
  }, [unservedPage, projectKey]);
  // Each page's route as last left, so its tab goes back to the review that was open rather than to the list.
  const lastRoutes = useRef(new Map<string, string | null>());
  useEffect(() => {
    if (page !== null) lastRoutes.current.set(page.key, page.route);
  }, [page]);
  const hrefOf = useCallback((route: string | null) => pageHash(projectKey, { key: shownPageKey ?? "", route }), [projectKey, shownPageKey]);
  // Writing the hash is the navigation, as for a project: `mount.tsx` reads the page's route from it. The tab of the
  // page already showing goes to that page's start (the reviews list from a review), as a site's home link does: a
  // new history entry, so back returns to where it was; on the start already, it does nothing.
  const showPage = (key: string) => {
    if (shownPageKey === key) {
      if (page !== null && page.route !== null) window.location.hash = pageHash(projectKey, { key, route: null });
      return;
    }
    window.location.hash = pageHash(projectKey, { key, route: lastRoutes.current.get(key) ?? null });
  };
  // Choosing a view, from its button or from an item's "show in", leaves a page for it: a new entry in the history, so
  // the browser's back returns to the page where it was.
  const setView = (target: View) => {
    if (shownPageKey !== null) window.location.hash = encodeURIComponent(projectKey);
    setViewShown(target);
  };
  // Which dates the calendar places items by, and what the board's lanes are (areas, or when items were filed or
  // last changed): both remembered in this browser, like the view itself.
  const [calendarDates, setCalendarDates] = usePreference<CalendarDates>("attraverso.calendar.dates", "planned", ["planned", "created", "updated"]);
  const [boardGroup, setBoardGroup] = usePreference<BoardGroup>("attraverso.board.group", "area", ["area", "created", "updated"]);
  // At or under `NARROW_PX` (`pageWidth.ts`) the viewer lays out for a phone: the pane starts closed, a tab opens as a page
  // of its own and the minimap starts hidden. The stylesheet's `data-upto-640` rules draw the same line. Watched
  // rather than read once, since the toolbar's place follows it (a sidebar on a wide screen, VIEW-73), and a window
  // resized past the line should move it there and back.
  const narrow = useNarrow();
  // The minimap is a help on a big screen and a quarter of a small one, so it starts hidden on a narrow one, and
  // the choice is remembered - **separately for each**. One shared choice meant hiding it on a phone-sized
  // window hid it on the desktop too, since every tab of the viewer shares one browser's storage.
  const [minimap, setMinimap] = usePreference<"shown" | "hidden">(
    narrow ? "attraverso.minimap.narrow" : "attraverso.minimap.wide",
    narrow ? "hidden" : "shown",
    ["shown", "hidden"],
  );
  // Auto layout (`VIEW-79.5`), off by default: whether a major change to what is shown resets the layout.
  const [autoLayout, setAutoLayout] = usePreference<"on" | "off">("attraverso.layout.auto", "off", ["on", "off"]);
  // Every project by default: a calendar is where you see what else is happening that week, and that is rarely
  // confined to one plan. One project is a click away and remembered.
  const [span, setSpan] = usePreference<"project" | "all">("attraverso.calendar.span", "all", ["project", "all"]);
  const allProjects = span === "all" && plan.projects.length > 1;
  // The area filters are the open project's, so a view of every project neither offers nor applies them.
  const isAcross = (each: View) => each === "plan" || (each === "calendar" && allProjects);
  const acrossProjects = isAcross(view);
  const [hoveredId, setHoveredId] = useState<string | null>(null); // a ticket with a dependency path, hovered
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null); // a dependency edge, hovered directly
  // A line clicked, kept lit until the canvas or another line is clicked, so where it goes can be followed without
  // holding the pointer on it.
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  // Line ids repeat across plans (`A->B`), so a line clicked on one plan would light its namesake on the next.
  useEffect(() => setSelectedEdgeId(null), [project?.key]);
  const [layoutNonce, setLayoutNonce] = useState(0); // bump to force a fresh auto-layout (e.g. after reset)
  // Which detail-pane sections are collapsed. Held here rather than in each section, so the choice survives
  // the pane unmounting - which happens on every item click. Images and comments start folded: they sit below
  // the prose, which is what an item is opened to read, and their counts still show on the closed heading, so a
  // folded one says whether it holds anything. Metrics stay open, being one line each.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(["images", "comments"]));
  const sectionProps = (name: string) => ({
    open: !collapsed.has(name),
    onToggle: () => setCollapsed((set) => toggle(set, name)),
  });

  /**
   * The agreed order (`PROJ-8`), resolved to items so the panel can show a title and an area colour.
   *
   * `asPlan` has already dropped done and soft-deleted refs, so the filtering rule lives in one place and the
   * viewer renders what it is handed. Anything still unresolvable is a store that moved under the page.
   */
  const next = useMemo(
    () => (project?.next ?? NO_REFS).flatMap((ref) => items.find((item) => item.id === ref) ?? []),
    [project, items],
  );
  // The pane's board (PROJ-16): the Next entries as tiles with their open work, laid out by the same
  // `nextBoard` as get_project's text, so the two agree on every place and number. Every loaded project's items
  // resolve a push's `key:REF` members, this one's included, as `boardOf` seeds them: a dep naming this project by its
  // own key is valid, and leaving the key out would draw it as a plan not loaded. One not loaded is drawn as such.
  const nextTiles = useMemo(() => {
    const elsewhere = new Map(plan.projects.map((p) => [p.key, p.key === project?.key ? items : p.items] as const));
    return nextBoard({ next: project?.next ?? NO_REFS, items, elsewhere });
  }, [plan.projects, project, items]);

  // The pane's width, dragged by its left edge and remembered in this browser: how much of the graph to give up
  // is a matter of screen and taste, not of the plan, so it is not saved anywhere shared.
  const [paneWidth, setPaneWidth] = useState(() =>
    readStoredText(PANE_WIDTH_KEY, z.coerce.number().check(z.gte(PANE_MIN_WIDTH)), PANE_DEFAULT_WIDTH),
  );
  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    // Captured, so every move and the release come here wherever the pointer goes: over a frame (the reviewer's page
    // was one), the frame's own document took them uncaptured, the width stopped following, and a release over it left
    // these listeners on, resizing the pane on every later move with no button held.
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = paneWidth;
    let width = startWidth;
    const move = (moved: PointerEvent) => {
      // Dragged left widens it: the pane is pinned to the right edge.
      width = Math.round(Math.min(Math.max(startWidth + startX - moved.clientX, PANE_MIN_WIDTH), window.innerWidth - 80));
      setPaneWidth(width);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      writeStoredText(PANE_WIDTH_KEY, String(width));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Ticket ids that touch a dependency path. Only these arm hover highlighting, so hovering a dependency-free
  // card (or an area box) never restyles the edges for nothing - a link surfaces from its own tickets or line.
  const linkedNodes = useMemo(() => {
    const linked = new Set<string>();
    for (const item of items) {
      for (const dep of item.deps) linked.add(dep).add(item.id);
    }
    return linked;
  }, [items]);

  const visibleItems = useMemo(
    () => items.filter((item) => !hiddenAreas.has(item.area) && !hiddenStatuses.has(item.status)),
    [items, hiddenAreas, hiddenStatuses],
  );

  const hiddenIds = useMemo(() => filteredOut(items, hiddenAreas, hiddenStatuses), [items, hiddenAreas, hiddenStatuses]);
  // What the view showing hides, which the pane beside it and the search dim. `hiddenIds` is the graph's answer (and the
  // board's), wrong in two ways for a view of every project: it applies the area filters, which are the open project's
  // and which such a view ignores, so it would dim items the tree shows; and it keeps a hidden parent with a shown
  // child, as the box around it, where the tree drops the parent and moves the child up. So here an item goes by its
  // own status alone.
  const hiddenHere = useMemo(
    () => (acrossProjects ? new Set(items.filter((item) => hiddenStatuses.has(item.status)).map((item) => item.id)) : hiddenIds),
    [acrossProjects, items, hiddenStatuses, hiddenIds],
  );

  // The plans nested below this one (`VIEW-63.2`), each drawn as a box holding its own graph, laid out from its own
  // plan's layout memory, when ticked in the project menu. The status filter reaches into them, so done work stays
  // hidden there too; the area filter is this plan's areas, which a nested plan doesn't share.
  const [shownNested, showNested] = useShownNested();
  // Every loaded plan's area names by its key, for the areas drawn inside a nested plan's box.
  const areaInfoByProject = useMemo(() => new Map(plan.projects.map((p) => [p.key, p.areaInfo])), [plan.projects]);
  const nestedPlans = useMemo(() => {
    const below = (key: string, seen: Set<string>): NestedPlan[] =>
      plan.projects
        .filter((p) => p.nestedIn === key && !seen.has(p.key) && shownNested.has(p.key))
        .map((p) => {
          const own = areasOf(p.items);
          return {
            key: p.key,
            name: p.name,
            items: p.items,
            colours: areaColours(own, p.areaOrder),
            memory: p.layout,
            hiddenIds: filteredOut(p.items, new Set(), hiddenStatuses),
            nested: below(p.key, new Set([...seen, p.key])),
          };
        });
    return project === null ? [] : below(project.key, new Set([project.key]));
  }, [plan.projects, project, hiddenStatuses, shownNested]);

  // Every plan nested below this one, however deep, for the project menu's checkboxes: a deeper one is listed under
  // its parent, and can be ticked only while that parent is shown, since its box sits inside the parent's.
  const nestedBelow = useMemo(() => {
    const out: { key: string; name: string; depth: number; parent: string }[] = [];
    const walk = (key: string, depth: number, seen: Set<string>): void => {
      for (const p of plan.projects) {
        if (p.nestedIn !== key || seen.has(p.key)) continue;
        out.push({ key: p.key, name: p.name, depth, parent: key });
        walk(p.key, depth + 1, new Set([...seen, p.key]));
      }
    };
    if (project !== null) walk(project.key, 0, new Set([project.key]));
    return out;
  }, [plan.projects, project]);
  const nestedDrawn = useMemo(() => {
    const drawn = new Set<string>();
    const walk = (list: NestedPlan[]): void => list.forEach((p) => (drawn.add(p.key), walk(p.nested)));
    walk(nestedPlans);
    return drawn;
  }, [nestedPlans]);

  // For each visible ticket, the filtered-out tickets it links to. Hovering it previews those as translucent
  // ghosts (the ghost effect below), so you can inspect a connection the current filters would otherwise hide.
  const previewReveal = useMemo(() => {
    const structural = (a: string, b: string) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
    const reveal = new Map<string, Set<string>>();
    const add = (host: string, ghost: string) => {
      const ghosts = reveal.get(host) ?? new Set<string>();
      ghosts.add(ghost);
      reveal.set(host, ghosts);
    };
    for (const item of items) {
      for (const dep of item.deps) {
        if (structural(dep, item.id)) continue;
        if (hiddenIds.has(item.id) && !hiddenIds.has(dep)) add(dep, item.id);
        if (hiddenIds.has(dep) && !hiddenIds.has(item.id)) add(item.id, dep);
      }
    }
    return reveal;
  }, [items, hiddenIds]);

  // React Flow needs controlled node/edge state (with change handlers) for dragging to take effect. The layout
  // is rebuilt whenever the items, filters, colour or selection change, from the layout's memory (`VIEW-23.1`):
  // every node's last position, so a rebuild puts things back where they were and a new item makes room for
  // itself instead of reshuffling the map. A drag is written into that memory, so a dropped node becomes its
  // new place and its neighbours are pushed aside around it.
  // Explicit generics: an empty literal would otherwise infer `never[]` and every later setNodes/setEdges
  // call would be a type error against it.
  const [nodes, setNodes] = useNodesState<RoadmapNode>([]);
  // The project another project's box or placeholder stands for, when this viewer has loaded it and so can open its
  // page: undefined for anything else, and for a project that isn't loaded here, which a click can't reach.
  const loadedKeys = useMemo(() => new Set(plan.projects.map((candidate) => candidate.key)), [plan.projects]);
  /** The item a ref names: this plan's for a bare ref, another loaded plan's for `key:REF`, or why there is none,
   *  kept apart so a dangling dependency in a loaded plan does not read as that plan being missing. */
  const resolveRef = useCallback(
    (ref: string): RoadmapItem | Missing => {
      const scope = splitScope(ref);
      const pool = scope === null ? items : plan.projects.find((candidate) => candidate.key === scope.project)?.items;
      if (pool === undefined) return "plan-not-loaded";
      return pool.find((item) => item.id === (scope?.ref ?? ref)) ?? "not-in-plan";
    },
    [items, plan.projects],
  );
  /** An item's direct sub-items, named as its ref is: `key:REF.1` under `key:REF`, so each resolves in its own plan. */
  const childrenOf = useMemo(() => {
    const index = new Map<string, string[]>();
    const add = (key: string | null, pool: readonly RoadmapItem[]) => {
      for (const item of pool) {
        const parent = parentRef(item.id);
        if (parent === null) continue;
        const named = (ref: string) => (key === null ? ref : `${key}:${ref}`);
        index.set(named(parent), [...(index.get(named(parent)) ?? []), named(item.id)]);
      }
    };
    add(null, items);
    for (const other of plan.projects) add(other.key, other.key === project?.key ? items : other.items);
    return (ref: string): readonly string[] => index.get(ref) ?? NO_REFS;
  }, [items, plan.projects, project]);
  /** What an item depends on, named from this plan (`depsNamedFrom`), as the rows resolve them. */
  const depsOf = useCallback(
    (ref: string): readonly string[] => {
      const item = resolveRef(ref);
      return typeof item === "string" ? NO_REFS : depsNamedFrom(ref, item.deps, project?.key);
    },
    [resolveRef, project],
  );
  /** An item's members' progress, for the graph's nodes (`ProgressByRef`), counted as a row counts them. */
  const progressByRef = useCallback(
    (ref: string) => membersOf(ref, { resolve: resolveRef, childrenOf, depsOf }).progress,
    [resolveRef, childrenOf, depsOf],
  );
  const projectOpened = useCallback(
    (node: RoadmapNode): string | undefined => {
      if (node.type === "ghost") return loadedKeys.has(node.data.project) ? node.data.project : undefined;
      if (node.type !== "area" || node.data.foreign !== true) return undefined;
      return node.data.nested ?? (loadedKeys.has(node.data.area) ? node.data.area : undefined);
    },
    [loadedKeys],
  );
  const opensProject = useCallback((node: RoadmapNode) => projectOpened(node) !== undefined, [projectOpened]);
  // React Flow's handle, for panning to a search hit, and the hit waiting to be panned to: picking one can first
  // unhide or expand it, so the pan waits until its node has been drawn (the effect below).
  const flow = useRef<ReactFlowInstance<RoadmapNode, Edge> | null>(null);
  const [panTo, setPanTo] = useState<string | null>(null);
  // An item picked from a list, to bring to the middle of the canvas at the zoom it is already at: found without the
  // canvas zooming away from what was being looked at. Waits for its node as `panTo` does.
  const [centreOn, setCentreOn] = useState<string | null>(null);
  // The open item's own menu: where else to see it (graph, calendar, board).
  const [itemMenu, setItemMenu] = useState(false);
  // The day the calendar should open on, when an item is shown there from its menu.
  const [calendarFocus, setCalendarFocus] = useState<{ date: string; nonce: number } | null>(null);
  useEffect(() => setItemMenu(false), [selectedId]);
  // Whether the graph on screen has started: the instance in `flow` outlives an unmount, so arriving from the
  // calendar or the board, a pan aimed at it went to a graph no longer drawn and was then dropped as done.
  const [flowReady, setFlowReady] = useState(false);
  useEffect(() => {
    if (view !== "graph") setFlowReady(false);
  }, [view]);
  useEffect(() => {
    if (panTo === null || flow.current === null || !flowReady) return;
    const node = nodes.find((candidate) => candidate.id === panTo);
    if (node === undefined || node.hidden === true) return;
    // An area's frame fills the canvas (VIEW-36); a card keeps some of its neighbourhood around it.
    const frame = isAreaId(panTo);
    const instance = flow.current;
    // A frame later, so a graph that has only just started has measured its nodes and done its own first fit.
    // Not cancelled on cleanup: clearing `panTo` below re-runs this effect, which would cancel its own pan.
    requestAnimationFrame(() =>
      void instance.fitView({ nodes: [{ id: panTo }], duration: 400, maxZoom: frame ? 1.2 : 1.1, padding: frame ? 0.08 : 0.6 }),
    );
    setPanTo(null);
  }, [panTo, nodes, flowReady]);
  useEffect(() => {
    if (centreOn === null || flow.current === null || !flowReady) return;
    const node = nodes.find((candidate) => candidate.id === centreOn);
    if (node === undefined || node.hidden === true) return;
    const instance = flow.current;
    // A frame later, so a card just brought back by a filter has been placed. Its size is the laid-out one when it
    // has never been measured, which culling makes the usual case for a card off screen.
    requestAnimationFrame(() => {
      const placed = instance.getInternalNode(centreOn);
      if (placed === undefined) return;
      const { x, y } = placed.internals.positionAbsolute;
      const laid = sizeOf(node);
      const width = placed.measured.width ?? laid.width;
      const height = placed.measured.height ?? laid.height;
      // Linear: the default "smooth" path zooms out mid-flight on a long pan, which is the zooming this avoids.
      void instance.setCenter(x + width / 2, y + height / 2, { zoom: instance.getZoom(), duration: 400, interpolate: "linear" });
    });
    setCentreOn(null);
  }, [centreOn, nodes, flowReady]);
  // A nested plan just ticked, to bring into view with the rest (VIEW-63.2.1): it is a satellite round the edge of
  // this plan, so it often lands off screen, where a tick would look like it did nothing. The whole graph is fitted
  // rather than the box alone, since where it sits beside this plan is the point. Waits for its box as `panTo` does.
  // Fitted to bounds worked out here from the laid-out boxes, not `fitView`, which counts only nodes React Flow has
  // measured: one culled off screen (`onlyRenderVisibleElements`) never has been, so the satellite would be left out.
  // Waited for by the plan's key, not the box's id alone: until the tick is laid out, that id is still the box of this
  // plan's placeholders for links to it, and fitting to that was fitting before the satellite was there. Settled the
  // moment the box is laid out, fitted or not: a box hidden by the filters (all its work done, with done hidden) has
  // nothing to bring into view, and a wait left pending would fire a surprise fit whenever it was next drawn.
  const [fitWith, setFitWith] = useState<string | null>(null);
  useEffect(() => {
    if (fitWith === null || flow.current === null || !flowReady) return;
    const box = nodes.find((node) => node.id === foreignBoxIdFor(fitWith) && node.type === "area" && node.data.nested === fitWith);
    if (box === undefined) return;
    setFitWith(null);
    if (box.hidden === true) return;
    const bounds = boundsOf(nodes.filter((node) => node.parentId === undefined && node.hidden !== true).map((node) => ({ ...node.position, ...sizeOf(node) })));
    const instance = flow.current;
    requestAnimationFrame(() => void instance.fitBounds(bounds, { duration: 400, padding: 0.1 }));
  }, [fitWith, nodes, flowReady]);
  const tickNested = useCallback(
    (keys: string[], shown: boolean) => {
      showNested(keys, shown);
      // Unticked, nothing is waiting to be brought into view any more. Ticked, waiting on one of them is enough, since
      // the fit takes in everything drawn.
      setFitWith(shown ? (keys[0] ?? null) : null);
    },
    [showNested],
  );
  // Zoom to an area's frame from the view menu: the whole frame, open or folded, rather than one card, so a big
  // plan is a menu of places to go. Asking to go to a hidden area shows it first, since that is plainly what was
  // meant, and the pan waits for its frame to be drawn. A narrow screen closes the menu on the way, since it covers
  // the canvas there; a wide one keeps it open, so you can hop from area to area.
  const zoomToArea = (area: string) => {
    setHiddenAreas((set) => (set.has(area) ? toggle(set, area) : set));
    setView("graph"); // the area's pane opens from the Plan tab too
    setPanTo(areaIdFor(area));
    if (narrow) setMenu(null);
  };
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  // The layout's memory lives in the plan (`VIEW-23.1`), so the map is the same on every device: read from the
  // served plan and saved back through the write path. A host that cannot write (the dev server, a published
  // copy) keeps it in this browser instead, and starts from the plan's when it has none of its own.
  // Hand-resized box sizes stay per browser either way, applied over the layout's own. `parents` is each node's
  // container as last laid out, which a drag needs to record its drop in the memory's container-relative terms;
  // `dropping` holds a drag's latest position until it ends.
  const shared = useMemo(() => canWrite(), []);
  const memory = useRef<LayoutMemory>(
    shared ? (project?.layout ?? {}) : (() => {
      const local = loadMemory(scope);
      return Object.keys(local).length > 0 ? local : (project?.layout ?? {});
    })(),
  );
  // Saves are coalesced: a drag can settle several times in quick succession, and the plan file is rewritten on
  // every save. A failed save keeps the layout in this browser rather than losing it.
  const pendingSave = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set by a drop or a reset, which must be saved even when the settled layout equals the memory they wrote.
  const unsaved = useRef(false);
  const remember = useCallback(
    (layout: LayoutMemory) => {
      if (!shared) return saveMemory(scope, layout);
      if (pendingSave.current !== null) clearTimeout(pendingSave.current);
      pendingSave.current = setTimeout(() => {
        pendingSave.current = null;
        saveLayout(scope, layout).catch((error: unknown) => {
          console.warn("the layout could not be saved to the plan; keeping it in this browser", error);
          saveMemory(scope, layout);
        });
      }, 400);
    },
    [scope, shared],
  );
  const resizedSizes = useRef<Record<string, BoxSize>>(loadSizes(scope));
  const parents = useRef<Map<string, string | undefined>>(new Map());
  const dropping = useRef<Record<string, XYPosition>>({});

  const handleNodesChange = useCallback(
    (changes: NodeChange<RoadmapNode>[]) => {
      const dropped: string[] = [];
      let sizeEnded = false;
      for (const change of changes) {
        if (change.type === "position") {
          if (change.position) dropping.current[change.id] = change.position;
          if (change.dragging === false) dropped.push(change.id);
        } else if (change.type === "dimensions" && change.dimensions && change.resizing !== undefined) {
          // Only a hand resize: React Flow also reports every node's measured size, without `resizing`, and
          // recording those would pin each box at its old size when the layout later grows it.
          resizedSizes.current[change.id] = change.dimensions;
          if (change.resizing === false) sizeEnded = true;
        }
      }
      if (sizeEnded) saveSizes(scope, resizedSizes.current);
      // An area resized by hand takes its overview with it as it goes, so the layer over it never lags the frame.
      const areaSizes = new Map<string, { width: number; height: number }>(
        changes.flatMap((change) =>
          change.type === "dimensions" && change.resizing !== undefined && change.dimensions && isAreaId(change.id)
            ? [[overviewIdFor(areaOfId(change.id)), change.dimensions] as const]
            : [],
        ),
      );
      setNodes((current) => {
        const applied = applyNodeChanges(changes, current);
        if (areaSizes.size === 0) return applied;
        return applied.map((node) => {
          const size = areaSizes.get(node.id);
          return size === undefined ? node : { ...node, style: { ...node.style, width: size.width, height: size.height } };
        });
      });
      if (dropped.length > 0) {
        for (const id of dropped) {
          const at = dropping.current[id];
          if (at) memory.current = { ...memory.current, [id]: remembered(parents.current.get(id), at) };
          delete dropping.current[id];
        }
        unsaved.current = true;
        setLayoutNonce((nonce) => nonce + 1); // settle the map around the drop, which then saves it
      }
    },
    [scope, setNodes],
  );

  const resetLayout = useCallback(() => {
    clearLayout(scope);
    memory.current = {};
    resizedSizes.current = {};
    unsaved.current = true;
    setLayoutNonce((nonce) => nonce + 1);
  }, [scope]);

  // A layout that changed on disk while the page was open - a `git stash`, a pull, another tab's drag - replaces
  // this page's memory when a live refresh brings it (VIEW-7). Without this the page kept the positions it opened
  // with and, on its next save, wrote them back over the change: a `git stash` was undone a moment later, and
  // `git stash pop` then conflicted with the page's rewrite. A drag of this page's own still waiting to be saved
  // wins, since its save follows and is the newer of the two.
  const servedLayout = useRef<LayoutMemory>(project?.layout ?? {});
  useEffect(() => {
    const served = project?.layout ?? {};
    if (!shared || sameLayout(served, servedLayout.current)) return;
    servedLayout.current = served;
    if (pendingSave.current !== null || unsaved.current || sameLayout(served, memory.current)) return;
    memory.current = served;
    setLayoutNonce((nonce) => nonce + 1);
  }, [project?.layout, shared]);

  // Auto layout (`VIEW-79.5`): with it on, a major change to what is shown - a status or an area filtered in or out,
  // an area folded or opened, an item added or deleted - is a press of the reset button, saving included.
  // Deliberately that simple: it is chosen on purpose, as "lay it out afresh every time" against "leave my layout
  // alone", to find out which suits which plan. Ticking a nested plan is not a change here, since it never moves the
  // root's layout (`VIEW-63.2.1`). Declared before the layout effect, so the reset's cleared memory is what that
  // effect reads in the same pass. Compared with the last values rather than run on every change, so the first
  // render, and a switch of the setting itself, reset nothing; nor does switching project, which changes all of them
  // and must not reset the layout of the project switched to.
  // The item set is by ref, so a live refresh that only edits items (a status, a title) is no change, and one that
  // adds or deletes an item is.
  const itemSet = useMemo(() => `${scope}\n${items.map((item) => item.id).sort().join(" ")}`, [scope, items]);
  const shownBefore = useRef({ hiddenAreas, hiddenStatuses, collapsedAreas, scope, itemSet });
  useEffect(() => {
    const before = shownBefore.current;
    shownBefore.current = { hiddenAreas, hiddenStatuses, collapsedAreas, scope, itemSet };
    if (autoLayout !== "on" || before.scope !== scope) return;
    if (
      before.hiddenAreas === hiddenAreas &&
      before.hiddenStatuses === hiddenStatuses &&
      before.collapsedAreas === collapsedAreas &&
      before.itemSet === itemSet
    )
      return;
    resetLayout();
  }, [autoLayout, hiddenAreas, hiddenStatuses, collapsedAreas, scope, itemSet, resetLayout]);

  useEffect(() => {
    // Lay out the full item set (so filtering only toggles `hidden`, never re-flows), from the memory, and
    // remember the result. Nodes deliberately do NOT depend on `hoveredId` - hover restyles edges only (see the
    // edge effect below), so it never rebuilds and repaints the node layer.
    const nodes = buildGraph(items, areas, colours, colourMode, { selectedId, hiddenIds, memory: memory.current, nested: nestedPlans });
    parents.current = new Map(nodes.map((node) => [node.id, node.parentId]));
    // Ticking a nested plan never reaches the committed layout (#206's review): its box is a satellite placed around
    // the root's areas rather than packed among them (VIEW-63.2.1), so no root area moves, and `memoryOf` leaves the
    // box out since its place is derived every time.
    const next = memoryOf(nodes);
    if (unsaved.current || !sameLayout(next, memory.current)) {
      unsaved.current = false;
      memory.current = next;
      remember(next);
    }
    // With anything filtered out, what is drawn is the visible items laid out again from that same memory, so
    // the map closes up around what is left instead of showing holes, and opens back out when the filter goes.
    // The memory itself only ever comes from the whole plan, above, so a filter never moves anything for good:
    // `arrange` keeps every visible pair's order, and switching the filter off restores the full map exactly.
    // The filtered-out nodes are still passed, hidden, from the full layout, because hovering a neighbour
    // previews them in place (the ghost effect below) and a hidden child needs its box to exist.
    const shown = items.filter((item) => !hiddenIds.has(item.id));
    let drawn = nodes;
    // A collapsed area is the same move (VIEW-34): drawn small, from the same memory, so the map closes up around
    // it and opens back out exactly when it is opened.
    if (shown.length < items.length || collapsedAreas.size > 0) {
      const full = new Map(nodes.map((node) => [node.id, node]));
      const compact = buildGraph(shown, areasOf(shown), colours, colourMode, { selectedId, memory: next, collapsed: collapsedAreas, order: "neighbours", nested: nestedPlans });
      const compactIds = new Set(compact.map((node) => node.id));
      // An overview's area is in its id (`overview:KEY`); a card's is its ref's prefix.
      const inCollapsed = (node: RoadmapNode) =>
        node.type !== "ghost" && collapsedAreas.has(node.type === "overview" ? (node.data as { area: string }).area : (node.id.split("-")[0] ?? ""));
      // Data from the full pass: it alone knows which links lead to something filtered out (the handle hints)
      // and counts an area's hidden items. Positions and box sizes from the compact one. A collapsed area keeps
      // its own data, which is its summary.
      drawn = [
        ...compact.map((node) =>
          node.type === "area" && node.data.collapsed !== undefined ? node : ({ ...node, data: full.get(node.id)?.data ?? node.data } as RoadmapNode),
        ),
        ...nodes.filter((node) => !compactIds.has(node.id)).map((node) => (inCollapsed(node) ? { ...node, hidden: true } : node)),
      ];
    }
    // React Flow's own selection survives the rebuild: it is what shows an area's resize handles, and the click that
    // opens an area in the pane (VIEW-49) also clears the selected item, which rebuilds the nodes - so without this
    // the handles flashed and vanished whenever an item had been selected first.
    setNodes((current) => {
      const picked = new Set(current.filter((node) => node.selected === true).map((node) => node.id));
      return drawn.map((node) => {
        // An overview takes its area's hand-set size, so it keeps covering the frame after a resize.
        const resized = resizedSizes.current[node.type === "overview" ? areaIdFor(node.data.area) : node.id];
        let sized: RoadmapNode = resized ? { ...node, style: { ...node.style, width: resized.width, height: resized.height } } : node;
        // An area's name and description (PROJ-3), for its title and its zoomed-out overview. Laid on here rather
        // than passed into the layout, which places boxes and has no use for what they are called. A nested plan's
        // areas take theirs from that plan (`VIEW-63.2`), whose key is in their ids (`elsewhere:key:...`, a plan
        // nested deeper keeping its own key there); its box is titled by the plan's name, so it takes none.
        const from = elsewhereProjectOf(node.id);
        const owner = from === undefined ? project?.areaInfo : areaInfoByProject.get(from);
        const info = (node.type === "area" || node.type === "overview") && node.data.nested === undefined ? owner?.[node.data.area] : undefined;
        if (info !== undefined) sized = { ...sized, data: { ...sized.data, name: info.name, description: info.description } } as RoadmapNode;
        // What a click takes to another project's page says so on hover (`opens-project`, styles.css): a nested plan's
        // box, and a box of another project's placeholders, or one of the placeholders, when that project is loaded
        // here. Not one that isn't, which has no page to go to, so it mustn't look like a link.
        if (opensProject(node)) sized = { ...sized, className: "opens-project" };
        return picked.has(node.id) ? { ...sized, selected: true } : sized;
      });
    });
    // layoutNonce forces a re-run after a reset or a drop (the memory ref changed, which React cannot see).
  }, [items, areas, colours, colourMode, selectedId, hiddenIds, collapsedAreas, layoutNonce, remember, setNodes, project?.areaInfo, areaInfoByProject, nestedPlans, opensProject]);

  // Edges are their own layer: hover and selection restyle them here without touching the node layout above.
  useEffect(() => {
    const edges = endOnBoxes(
      [
        ...buildEdges(items, colours, colourMode, { selectedId, hoveredId, hoveredEdgeId, hiddenIds, collapsed: collapsedAreas, showMentions }),
        ...(project === null ? [] : nestedEdges(nestedPlans, project.key, colourMode, showMentions)),
      ],
      nestedPlans,
      hiddenIds,
    );
    // The hovered and the clicked line lit here, after every line has its final id, rather than inside `buildEdges`:
    // a line into a nested plan's box is renamed on the way (`@box`), and one inside the box is scoped, so the ids
    // `buildEdges` compared against never matched them and those lines couldn't be hovered.
    setEdges(
      edges.map((edge) => {
        const clicked = edge.id === selectedEdgeId;
        if (!clicked && edge.id !== hoveredEdgeId) return edge;
        // Brightened from the resting grey, keeping a hue `buildEdges` already lit it with.
        // Lit, never unhidden: a clicked line a filter has since hidden stays hidden.
        const resting = edge.style?.stroke === undefined || edge.style.stroke === EDGE_REST;
        return { ...edge, animated: clicked || edge.animated, style: { ...edge.style, strokeWidth: 2.5, opacity: 1, stroke: clicked ? "#e2e8f0" : resting ? EDGE_LIT : edge.style!.stroke } };
      }),
    );
  }, [items, colours, colourMode, selectedId, hoveredId, hoveredEdgeId, selectedEdgeId, hiddenIds, collapsedAreas, showMentions, setEdges, nestedPlans, project]);

  // What is drawn: the nodes as laid out, with each open area carrying its picture of its cards when far out
  // (`VIEW-78`). The cards themselves stay mounted and are hidden by CSS (`graph--far`): unmounting ~350 of them took a
  // quarter of a second on a slowed CPU, and mounting them back as long, where hidden by `content-visibility` they cost
  // the browser next to nothing and come back without React doing anything. Derived rather than written into `nodes`,
  // so the layout, the layout memory and every patch to `nodes` never see it.
  const pictures = useMemo(() => (far ? picturesOf(nodes) : undefined), [far, nodes]);
  const drawnNodes = useMemo(
    () =>
      pictures === undefined
        ? nodes
        : nodes.map((node): RoadmapNode => {
            if (node.type !== "area" || node.data.collapsed !== undefined) return node;
            const picture = pictures.get(node.id);
            return picture === undefined ? node : { ...node, data: { ...node.data, picture } };
          }),
    [nodes, pictures],
  );

  // Ghost preview: while a ticket with filtered-out links is hovered, un-hide those neighbours as translucent
  // ghosts (and restore them on leave). A targeted patch of just those nodes - not a rebuild - so the rest of
  // the graph never repaints. Their edges are revealed by `buildEdges` (see `ghostRevealed`).
  const ghostedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const ghosts = (hoveredId ? previewReveal.get(hoveredId) : undefined) ?? new Set<string>();
    const previous = ghostedRef.current;
    if (ghosts.size === 0 && previous.size === 0) return;
    setNodes((current) =>
      current.map((node) => {
        if (ghosts.has(node.id)) return { ...node, hidden: false, style: { ...node.style, opacity: 0.42 } };
        if (previous.has(node.id)) {
          const style = { ...node.style };
          delete style.opacity;
          return { ...node, hidden: hiddenIds.has(node.id), style };
        }
        return node;
      }),
    );
    ghostedRef.current = ghosts;
  }, [hoveredId, previewReveal, hiddenIds, setNodes]);

  useEffect(() => {
    if (!moving) return;
    const leave = (event: KeyboardEvent) => event.key === "Escape" && setMoving(false);
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [moving]);

  const selected = selectedId ? (items.find((item) => item.id === selectedId) ?? null) : null;
  const paneOpen = selected !== null || areaShown !== null || listShown !== null;
  // Whether the pane's content runs on below its bottom edge, for the fade that says so. Watched rather than
  // computed, since the answer changes with scrolling, with an item's details arriving, with a section opening
  // and with a resize; the scroller is looked up each time, because what the pane holds swaps it for another.
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pane = paneRef.current;
    if (!paneOpen || pane === null) return;
    const update = () => {
      const scroller = pane.querySelector<HTMLElement>(".detail");
      const more = scroller !== null && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 2;
      pane.dataset.more = String(more);
    };
    update();
    pane.addEventListener("scroll", update, true); // scroll does not bubble, so caught on the way down
    const mutations = new MutationObserver(update);
    mutations.observe(pane, { childList: true, subtree: true, characterData: true });
    const sizes = new ResizeObserver(update);
    sizes.observe(pane);
    return () => {
      pane.removeEventListener("scroll", update, true);
      mutations.disconnect();
      sizes.disconnect();
    };
  }, [paneOpen]);

  /**
   * What the calendar places (`CAL-3`). For one project it is exactly what the graph shows - the filters apply
   * and the colour follows the colour toggle. Across every project, the area filters are dropped, since areas
   * are per-project and the chips only list this one's, while the status filters still apply, since status is
   * one vocabulary everywhere. Colour is then by project, which is the question a combined view raises first.
   */
  const projectColours = useMemo(() => areaColours(plan.projects.map((p) => p.key)), [plan.projects]);
  // Projects switched off in the calendar's key, when it shows them all: per page, like the other filters.
  const [hiddenProjects, setHiddenProjects] = useState<Set<string>>(new Set());
  /**
   * Every item coloured as the graph and the board colour it (by area, or by status), so an item is the same colour
   * in every view. Across projects, each project's areas are coloured as that project's own graph colours them, and
   * the project is a stripe down the item's left edge (`projectColour`), matched by the key under the calendar.
   */
  const calendarEntries = useMemo((): CalendarEntry[] => {
    const tint = (item: RoadmapItem, areaColour: Record<string, string>) =>
      colourMode === "status" ? STATUSES[item.status].colour : areaColour[item.area]!;
    if (allProjects) {
      return plan.projects
        .filter((p) => !hiddenProjects.has(p.key))
        .flatMap((p) => {
          const own = p.key === project?.key ? colours : areaColours(areasOf(p.items), p.areaOrder);
          return p.items
            .filter((item) => !hiddenStatuses.has(item.status))
            .map((item) => ({ project: p.key, item, colour: tint(item, own), projectColour: projectColours[p.key]! }));
        });
    }
    if (!project) return [];
    return visibleItems.map((item) => ({ project: project.key, item, colour: tint(item, colours) }));
  }, [allProjects, plan.projects, hiddenProjects, hiddenStatuses, projectColours, project, visibleItems, colourMode, colours]);
  const datedCount = useMemo(
    () => calendarEntries.filter((entry) => spanBy(entry.item, calendarDates) !== null).length,
    [calendarEntries, calendarDates],
  );

  // An item in another project (a calendar entry, a `key:REF` dependency) switches project through the URL, which
  // remounts with that item open.
  const selectInProject = (key: string, ref: string) => {
    if (key === project?.key) setSelectedId(ref);
    else window.location.hash = `${encodeURIComponent(key)}/${encodeURIComponent(ref)}`;
  };
  const pickFromPlan = (key: string, ref: string, place: TreePlace) => {
    if (key !== project?.key) leavePlace(key, place, hiddenStatuses);
    selectInProject(key, ref);
    setCameFrom(null);
  };
  const openAreaFromPlan = (key: string, area: string, place: TreePlace) => {
    if (key === project?.key) return openArea(area);
    leavePlace(key, place, hiddenStatuses);
    sessionStorage.setItem(HANDOVER, JSON.stringify({ kind: "area", at: key, area } satisfies Handover));
    window.location.hash = encodeURIComponent(key);
  };
  /** Open an item of this project from the Next pane, which its pane then offers the way back to. */
  const pickFromNext = (ref: string) => {
    const item = items.find((candidate) => candidate.id === ref);
    if (item === undefined) return;
    goToItem(item);
    setCameFrom("next");
  };
  /** A Next lane's row: this project's opens with the way back to Next; another loaded project's switches to it, and
   *  hands the way back over the switch, which remounts the viewer and would otherwise forget it. */
  const pickRowFromNext = (ref: string) => {
    const scope = splitScope(ref);
    if (scope === null) return () => pickFromNext(ref);
    const open = itemListRows.pick(ref);
    if (open === undefined || project === null) return open;
    return () => {
      sessionStorage.setItem(HANDOVER, JSON.stringify({ kind: "opened", at: `${scope.project}/${scope.ref}`, from: project.key } satisfies Handover));
      open();
    };
  };
  /** What the item pane's lists of items share: a ref naming another project (`key:REF`) opens that project on the
   *  item when this viewer has it loaded; one that isn't loaded has nowhere to go, so its row says so. */
  const itemListRows = {
    resolve: resolveRef,
    childrenOf,
    depsOf,
    colourOf: nextColourOf,
    hidden: hiddenHere,
    pick: (ref: string) => {
      const scope = splitScope(ref);
      if (scope === null) return () => setSelectedId(ref);
      return loadedKeys.has(scope.project) ? () => selectInProject(scope.project, scope.ref) : undefined;
    },
  };
  /**
   * The open item's body, comments and images, fetched when the pane opens it (VIEW-29) rather than carried for
   * every item in the bulk feed. Fetched again whenever the plan reloads (`plan` is a new object then), so an
   * upload, a status change or an edit made elsewhere shows up in the pane too. A slow answer for the previous
   * item is aborted rather than allowed to land on the next one.
   */
  const [detail, setDetail] = useState<{ ref: string; state: "loading" | "missing" | "failed" } | ItemDetail | null>(null);
  const selectedRef = selected?.id ?? null;
  useEffect(() => {
    if (selectedRef === null || project === null) return setDetail(null);
    const abort = new AbortController();
    // Keep showing what is already there for this item while it refreshes, so a reload does not flash "loading".
    setDetail((current) => (current !== null && current.ref === selectedRef ? current : { ref: selectedRef, state: "loading" }));
    fetchItem(project.key, selectedRef, abort.signal)
      .then((found) => setDetail(found ?? { ref: selectedRef, state: "missing" }))
      .catch((error: unknown) => {
        if ((error as Error).name !== "AbortError") setDetail({ ref: selectedRef, state: "failed" });
      });
    return () => abort.abort();
  }, [selectedRef, project, plan]);
  const loaded = detail !== null && "body" in detail && detail.ref === selectedRef ? detail : null;

  const toggle = <T,>(set: Set<T>, value: T): Set<T> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  /**
   * A search hit, picked (VIEW-25). An item - or a comment, which picks the item it is about - is selected where
   * it sits (see `goToItem`). A hit the filters hide brings back its status and its area rather than doing nothing,
   * since someone who picked it wants to see it.
   */
  const pickHit = (hit: SearchHit) => {
    const item = hit.ref === null ? undefined : items.find((candidate) => candidate.id === hit.ref);
    if (item === undefined) return;
    goToItem(item);
    setCameFrom("search");
  };
  /** Undo the filters that hide an item in a view: its status, and its area where the area filters apply. */
  const bringBack = (item: RoadmapItem, target: View) => {
    const across = isAcross(target);
    if (across ? !hiddenStatuses.has(item.status) : !hiddenIds.has(item.id)) return;
    setHiddenStatuses((set) => (set.has(item.status) ? toggle(set, item.status) : set));
    if (!across) setHiddenAreas((set) => (set.has(item.area) ? toggle(set, item.area) : set));
  };
  /** Show an item in a given view, from its pane's menu: panned to on the graph, its month on the calendar, its
   *  card on the board. Brought back first if the filters hide it, as a search hit is. */
  const showIn = (item: RoadmapItem, target: View) => {
    setItemMenu(false);
    bringBack(item, target);
    setView(target);
    if (target === "graph") setPanTo(item.id);
    if (target === "board" || target === "plan") setReveal({ ref: item.id, nonce: Date.now() });
    const span = spanBy(item, calendarDates);
    if (target === "calendar" && span !== null) setCalendarFocus({ date: span.start, nonce: Date.now() });
  };
  const goToItem = (item: RoadmapItem) => {
    bringBack(item, view);
    // Found without losing your place: on the graph it is brought to the middle at the zoom you were at, rather than
    // zoomed to, and a page (a review) isn't left for it, since the pane beside the page shows the item. "Show in the
    // graph" in its menu still zooms to it. The board and the plan scroll to it. The calendar stays the calendar
    // (Alden, #208's review): the pane is what a pick is for, so a dated item's month is shown and an undated one moves
    // nothing; switching views is the item menu's "Show in", a choice of its own.
    if (shownPageKey === null && view === "graph") setCentreOn(item.id);
    if (shownPageKey === null && (view === "board" || view === "plan")) setReveal({ ref: item.id, nonce: Date.now() });
    const span = spanBy(item, calendarDates);
    if (shownPageKey === null && view === "calendar" && span !== null) setCalendarFocus({ date: span.start, nonce: Date.now() });
    setSelectedId(item.id);
  };

  const onNodeClick: NodeMouseHandler = (_event, node) => {
    // Anything inside a nested plan's box (`VIEW-63.2`) opens that plan's own page, where it can be worked on: a card
    // with that item open, an area or anything else on the plan itself. Nothing in it is this plan's to open here.
    if (isElsewhere(node.id) && node.type !== "ghost") {
      const key = encodeURIComponent(elsewhereProjectOf(node.id) ?? "");
      window.location.hash =
        node.type === "item" || node.type === "ticket" ? `${key}/${encodeURIComponent((node.data as { item: RoadmapItem }).item.id)}` : key;
      return;
    }
    // A nested plan's box opens that plan; a box of another project's placeholders, or a placeholder, opens that
    // project (with the item, for a placeholder) when it is loaded here, and does nothing when it isn't.
    const opened = projectOpened(node as RoadmapNode);
    if (opened !== undefined) {
      const ref = node.type === "ghost" ? (node.data as { ref: string }).ref : undefined;
      window.location.hash = ref === undefined ? encodeURIComponent(opened) : `${encodeURIComponent(opened)}/${encodeURIComponent(ref)}`;
      return;
    }
    if (node.type === "item" || node.type === "ticket") {
      setSelectedId((node.data as { item: RoadmapItem }).item.id);
      setCameFrom(null);
    }
    const summary = node.data as { area?: string; collapsed?: unknown; foreign?: boolean };
    // A folded summary opens the area, which is what it is for; an open frame shows the area in the pane (VIEW-49).
    // A frame holding another project's items is not an area of this one, so it has nothing to show.
    if (node.type === "area" && summary.area !== undefined) {
      if (summary.collapsed !== undefined) expandArea(summary.area);
      else if (summary.foreign !== true) openArea(summary.area);
    }
  };
  // Double-clicking an open area's frame folds it back up.
  const onNodeDoubleClick: NodeMouseHandler = (_event, node) => {
    const box = node.data as { area?: string; collapsed?: unknown; foreign?: boolean };
    if (node.type === "area" && box.collapsed === undefined && box.foreign !== true && box.area !== undefined) {
      const area = box.area;
      setCollapsedAreas((collapsed) => new Set(collapsed).add(area));
      if (selectedId?.split("-")[0] === area) setSelectedId(null);
    }
  };

  // Hover a ticket that has a dependency path to light the paths directly attached to it (dependency-free cards
  // and area boxes are ignored); hover an edge to light just that one.
  const onNodeMouseEnter: NodeMouseHandler = (_event, node) => {
    if (linkedNodes.has(node.id)) setHoveredId(node.id);
  };
  const onNodeMouseLeave: NodeMouseHandler = () => setHoveredId(null);
  const onEdgeMouseEnter: EdgeMouseHandler = (_event, edge) => setHoveredEdgeId(edge.id);
  const onEdgeMouseLeave: EdgeMouseHandler = () => setHoveredEdgeId(null);

  // What the filters in the settings apply to: every project's items in a view of them all, where only the statuses do.
  const filterable = useMemo(() => (acrossProjects ? plan.projects.flatMap((p) => p.items) : items), [acrossProjects, plan.projects, items]);
  const counts = useMemo(() => {
    const byArea = new Map<string, number>();
    const byStatus = new Map<Status, number>();
    for (const item of filterable) {
      byArea.set(item.area, (byArea.get(item.area) ?? 0) + 1);
      byStatus.set(item.status, (byStatus.get(item.status) ?? 0) + 1);
    }
    return { byArea, byStatus };
  }, [filterable]);
  const hiddenCount = acrossProjects ? filterable.filter((item) => hiddenStatuses.has(item.status)).length : items.length - visibleItems.length;
  // Why the view is blank, when the plan is empty or its filters hid everything (VIEW-71). Not across projects: that
  // calendar's filters are per project, and it says its own when nothing has a date.
  const viewNotice = useMemo(
    () => (project === null || acrossProjects ? null : emptyViewNotice(items, hiddenStatuses, hiddenAreas)),
    [project, acrossProjects, items, hiddenStatuses, hiddenAreas],
  );

  // The project switcher on a wide screen (VIEW-73), floating with the other controls at the canvas's top left and in
  // the board's corner, the same shape as they are: the project's name, and a dropdown when there is more than one,
  // the real <select> laid over it invisibly (`.picker__native`) so the browser's own list opens. A phone keeps the
  // switcher in its top bar; the sidebar's logo is a switcher too, for the calendar, which has no room for this.
  // What the view settings hold (VIEW-37): the filters and layout controls, in a dialog on a phone and in the
  // right-hand pane on a wide screen.
  const viewSettings = (
    <>
              {/* Which plan this is, here rather than under the title, where it was a second line on every screen
                  for a question asked occasionally; the count beside it moved to the view button's caption. The
                  plan file's basename, with the full path on hover. In cloud mode there is no file (OPS-11), so it
                  is the project's name alone: the connection string is not a name, and it carries a password. */}
              <div className="settings__head" title={plan.storePath ?? undefined}>
                {project?.name ?? "No project"}
                {plan.storePath !== null && ` - ${project?.file ?? plan.storePath.split("/").pop()}`}
              </div>
              {/* How much the filters below hide, where the sidebar's gear carries no count (VIEW-73). */}
              <div className="settings__note">{hiddenCount > 0 ? `${hiddenCount} hidden by these filters` : "Everything shown"}</div>
              {!acrossProjects && <div className="settings__label">Areas</div>}
              {!acrossProjects && (
                <div className="filters__group">
                  {areas.map((area) =>
                    view === "graph" ? (
                      // Two buttons in one pill: the name goes there, the eye beside it shows and hides. Going is the
                      // big target because it is the common act on a big plan; two buttons because one cannot hold another.
                      <span key={area} className="chip-pair" data-off={hiddenAreas.has(area)}>
                        <button
                          className="chip"
                          style={{ "--area": colours[area] } as React.CSSProperties}
                          onClick={() => zoomToArea(area)}
                          title={hiddenAreas.has(area) ? `Show ${area} and zoom to it` : `Zoom to ${area}`}
                        >
                          {/* As the graph's area titles have it: the name in the area's colour, the key after it. */}
                          <span className="chip__name">{areaName(area) ?? area}</span>
                          {areaName(area) !== null && <span className="chip__key">{area}</span>}
                          <span className="chip__count">{counts.byArea.get(area)}</span>
                        </button>
                        <button
                          className="chip chip--eye"
                          onClick={() => setHiddenAreas((set) => toggle(set, area))}
                          title={hiddenAreas.has(area) ? `Show ${area}` : `Hide ${area}`}
                          aria-label={hiddenAreas.has(area) ? `Show ${area}` : `Hide ${area}`}
                        >
                          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                            <path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" fill="none" stroke="currentColor" strokeWidth="1.4" />
                            <circle cx="8" cy="8" r="2" fill="currentColor" />
                            {hiddenAreas.has(area) && <path d="M2.5 13.5l11-11" stroke="currentColor" strokeWidth="1.4" />}
                          </svg>
                        </button>
                      </span>
                    ) : (
                      <button
                        key={area}
                        className="chip"
                        data-off={hiddenAreas.has(area)}
                        style={{ "--area": colours[area] } as React.CSSProperties}
                        onClick={() => setHiddenAreas((set) => toggle(set, area))}
                      >
                        <span className="chip__name">{areaName(area) ?? area}</span>
                        {areaName(area) !== null && <span className="chip__key">{area}</span>}
                        <span className="chip__count">{counts.byArea.get(area)}</span>
                      </button>
                    ),
                  )}
                </div>
              )}
              {/* Both, as with expand and collapse: with some hidden, which way one toggle goes is a guess. "Hide all"
                  then one name is the quick way to look at a single area. */}
              {!acrossProjects && (
                <div className="settings__row">
                  <button className="chip" disabled={hiddenAreas.size === 0} onClick={() => setHiddenAreas(new Set())}>
                    Show all
                  </button>
                  <button
                    className="chip"
                    disabled={areas.every((area) => hiddenAreas.has(area))}
                    onClick={() => setHiddenAreas(new Set(areas))}
                  >
                    Hide all
                  </button>
                </div>
              )}
              <div className="settings__label">Statuses</div>
              <div className="filters__group">
                {STATUS_KEYS.map((status) => (
                  <button
                    key={status}
                    className="chip"
                    data-off={hiddenStatuses.has(status)}
                    style={{ "--area": STATUSES[status].colour } as React.CSSProperties}
                    onClick={() => setHiddenStatuses((set) => toggle(set, status))}
                  >
                    {/* The status's own icon rather than a dot, so the chip reads as the cards do. */}
                    <span className="chip__icon" aria-hidden="true">
                      <StatusIcon status={status} />
                    </span>
                    {STATUSES[status].label}
                    <span className="chip__count">{counts.byStatus.get(status) ?? 0}</span>
                  </button>
                ))}
              </div>
              <div className="settings__label">Links</div>
              <div className="filters__group">
                <button
                  className="chip"
                  data-off={!showMentions}
                  onClick={() => setShowMentions((on) => !on)}
                  title="Draw a dotted line where an item's text names another. A selected item's show either way."
                >
                  Mentions
                </button>
              </div>
              <div className="settings__row">
              {view === "calendar" && plan.projects.length > 1 && (
                <button
                  className="chip"
                  data-on={allProjects}
                  onClick={() => setSpan(allProjects ? "project" : "all")}
                  title="Show every project's dated items on one calendar, coloured by project"
                >
                  All projects
                </button>
              )}
              </div>
              {view === "graph" && <div className="settings__label">Layout</div>}
              <div className="settings__row">
              {/* Both, rather than one toggle: with some areas folded, which way a toggle goes is a guess. */}
              {view === "graph" && (
                <button
                  className="chip"
                  disabled={collapsedAreas.size === 0}
                  onClick={() => setCollapsedAreas(new Set())}
                  title="Open every area. Click a folded area to open just that one"
                >
                  Expand all
                </button>
              )}
              {view === "graph" && (
                <button
                  className="chip"
                  disabled={areas.every((area) => collapsedAreas.has(area))}
                  onClick={() => {
                    setSelectedId(null); // or the selection would open its area straight back up
                    setCollapsedAreas(new Set(areas));
                  }}
                  title="Fold every area into a summary. Double-click an open area's frame to fold just that one"
                >
                  Collapse all
                </button>
              )}
              {view === "graph" && (
                <button
                  className="chip"
                  data-on={autoLayout === "on"}
                  aria-pressed={autoLayout === "on"}
                  onClick={() => setAutoLayout(autoLayout === "on" ? "off" : "on")}
                  title="Lay the map out afresh, as the reset button does, whenever a status or an area is shown or hidden, or an area folded or opened"
                >
                  Auto layout
                </button>
              )}
              </div>
    </>
  );
  // What is set rarely (VIEW-56): behind the kebab on a phone, and at the foot of the settings pane on a wide screen.
  const moreSettings = (
    <>
              <div className="settings__label">Colour cards by</div>
              <div className="segmented" role="group" aria-label="Colour by">
                {COLOUR_MODES.map((mode) => (
                  <button key={mode} className="segmented__btn" data-on={colourMode === mode} onClick={() => setColourMode(mode)}>
                    {sentence(mode)}
                  </button>
                ))}
              </div>
              {/* What the board's lanes are (VIEW-46): its areas, or when things were filed or last touched. */}
              {view === "board" && <div className="settings__label">Group board by</div>}
              {view === "board" && (
                <div className="segmented" role="group" aria-label="Group board by">
                  {(["area", "created", "updated"] as const).map((group) => (
                    <button key={group} className="segmented__btn" data-on={boardGroup === group} onClick={() => setBoardGroup(group)}>
                      {group === "updated" ? "Modified" : sentence(group)}
                    </button>
                  ))}
                </div>
              )}
              {/* Whatever the host adds (`extensions.ts`): nothing, from this package's own two hosts. */}
              {MenuActions !== undefined && (
                <>
                  <div className="settings__label">Plan</div>
                  <div className="settings__row">
                    <MenuActions plan={plan} project={project} reload={reload} />
                  </div>
                </>
              )}
              {VIEWER_VERSION !== null && <div className="settings__version">attraverso {VIEWER_VERSION}</div>}
    </>
  );
  // Search, the same in every view: in the phone's top bar, and leading the sidebar on a wide screen.
  const searchButton = (
          <button
            className="toolbtn"
            data-on={listShown === "search"}
            aria-label="Search"
            title="Search (/ or Cmd+K)"
            onClick={() => (listShown === "search" ? setListShown(null) : openList("search"))}
          >
            <span className="toolbtn__main">
              <SearchIcon />
            </span>
            <span className="toolbtn__sub">Search</span>
          </button>
  );
  // Writing the hash is the navigation: `hashchange` re-runs the selection in `main.tsx`. A page shown stays shown, at
  // its route, since a page is the viewer's rather than the project's (VIEW-74.2.2): only the hash's project changes.
  const switchProject = (key: string) => {
    window.location.hash = shownPageKey === null ? encodeURIComponent(key) : pageHash(key, { key: shownPageKey, route: page?.route ?? null });
  };
  // On a wide screen the switcher is a menu of our own rather than the browser's list (a phone keeps that, for its own
  // picker and the screen reader), because it holds more than a choice of one: the projects to switch to, and below
  // them, checkboxes for the plans nested in this one to draw on its graph (`VIEW-63.2`). The pill says how many are
  // drawn ("+1"), so what the graph is showing is clear with the menu closed.
  const projectFab =
    !narrow &&
    (plan.projects.length <= 1 ? (
      <span className="next-fab project-fab">{project?.name ?? "no project"}</span>
    ) : (
      <ProjectMenu
        label={project?.name ?? "choose a project"}
        current={project?.key ?? null}
        projects={plan.projects.map((candidate) => ({ key: candidate.key, name: candidate.name, nestedIn: candidate.nestedIn }))}
        nested={nestedBelow}
        drawn={nestedDrawn}
        shown={shownNested}
        onSwitch={switchProject}
        onShow={tickNested}
      />
    ));

  return (
    // On a wide screen the toolbar is a sidebar down the left (VIEW-73), holding the agreed order and the context
    // sections too, so the canvas is left to the graph; a phone keeps the bar across the top.
    <div className="app" data-sidebar={!narrow} data-page={shownPageKey ?? undefined}>
      <header className="topbar">
        <div className="topbar__title">
          {/* The switcher takes the title's place rather than sitting beside it, since both would be saying the
              project's name. It is absent when there is nothing to switch to, and present with no project
              chosen - landing on the root of a multi-project store is exactly when you need it (VIEW-4). */}
          {/* The mark sits in the name's row rather than in a corner of its own spanning the subtitle too: on a phone
              the toolbar has no width to spare for a mark that tall. */}
          <span className="picker-wrap" title={project?.name ?? "no project"}>
          <Logo className="picker__logo" crop="icon" />
          {/* The name reads as a title, and shows it is a switcher only when hovered, with the plan file as a faint
              caption after it: "which file is this?" is occasional, so it gets a whisper rather than a line. Absent
              in cloud mode, where there is no file (OPS-11).

              **Drawn by us, with the real <select> laid over it, invisible.** A native select can only show its
              chosen option's text, so the caption could not sit inside it; replacing it with a custom dropdown would
              lose the phone's own picker, the keyboard and the screen reader for the sake of one caption. Clicking
              lands on the select, which opens the browser's own list, and the <label> is what ties the two. */}
          {/* On a wide screen the logo stands alone (VIEW-73): the project switcher is the pill over each view. */}
          {narrow && (() => {
            // The project's own plan file, relative to its repo (VIEW-48): a split plan has two, which the
            // basename alone named identically. An older server sends no map, so fall back to the basename.
            const file = project?.file ?? (plan.storePath === null ? null : plan.storePath.split(",")[0]!.split("/").pop()!);
            const caption = file !== null && (
              <span className="picker__file" title={plan.storePath ?? undefined}>
                <bdi>{file}</bdi>
              </span>
            );
            if (plan.projects.length <= 1) {
              return (
                <span className="picker picker--static">
                  <strong className="picker__name">{project?.name ?? "no project"}</strong>
                  {caption}
                </span>
              );
            }
            return (
              <label className="picker" title="Switch project">
                <span className="picker__name">{project?.name ?? "choose a project"}</span>
                {caption}
                <select
                  className="picker__native"
                  aria-label="Project"
                  value={project?.key ?? ""}
                  onChange={(event) => switchProject(event.target.value)}
                >
                  {project === null && <option value="">choose a project</option>}
                  {plan.projects.map((candidate) => (
                    <option key={candidate.key} value={candidate.key}>
                      {candidate.name}
                    </option>
                  ))}
                </select>
              </label>
            );
          })()}
          </span>
        </div>
        <div className="filters">
          {/* Toolbar buttons carry their detail underneath rather than inline (a caption below the icon), which
              is what lets the toolbar fit a phone's width in one row. */}
          {/* The views as tabs (VIEW-57), always all there, with the one showing highlighted: a switch that
              only offers the others leaves you working out where you are from what is missing. */}
          {/* On a wide screen search leads the sidebar, above the views (VIEW-73). */}
          {!narrow && searchButton}
          <div className="view-tabs" role="tablist" aria-label="View">
            {VIEWS.map((candidate) => (
              <button
                key={candidate}
                className="toolbtn"
                role="tab"
                aria-selected={shownPageKey === null && candidate === view}
                data-on={shownPageKey === null && candidate === view}
                title={`Show the ${candidate}`}
                onClick={() => setView(candidate)}
              >
                <span className="toolbtn__main">{VIEW_ICONS[candidate]()}</span>
                <span className="toolbtn__sub">{sentence(candidate)}</span>
              </button>
            ))}
            {/* A built-in page as a tab beside the views (VIEW-74.2): it fills the main area in their place, on a phone as
                on a wide screen. */}
            {pageTabs.map((tab) => (
              <button
                key={tab.key}
                className="toolbtn"
                role="tab"
                aria-selected={shownPageKey === tab.key}
                data-on={shownPageKey === tab.key}
                title={`Show ${tab.label}`}
                onClick={() => showPage(tab.key)}
              >
                <span className="toolbtn__main">{HostTabIcon()}</span>
                <span className="toolbtn__sub">{sentence(tab.label)}</span>
              </button>
            ))}
          </div>
          {narrow && searchButton}
          {/* Every setting behind one gear (VIEW-37, VIEW-73): on a phone the toolbar was most of the screen, so they
              live in one dialog, what is shown first and what is set rarely below it, as the wide screen's pane has
              them. How much the filters hide is the dialog's first line. */}
          {narrow && (
            <button
              className="toolbtn"
              data-on={settingsOpen}
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              aria-label="Settings"
              title="Settings"
              onClick={() => setMenu(settingsOpen ? null : "view")}
            >
              <span className="toolbtn__main">
                <GearIcon />
              </span>
              <span className="toolbtn__sub">Settings</span>
            </button>
          )}
          {/* The sidebar's foot on a wide screen (VIEW-73): the agreed order, which opens in the
              right-hand pane, and one gear for every setting, opening there too (what is shown first, what is set
              rarely below it). The canvas keeps only the project switcher. Next carries no count, which cluttered
              the rail, and it opens on an empty list too, which says how to fill one. */}
          {!narrow && (
            <div className="rail-foot">
              <button
                className="toolbtn"
                data-on={listShown === "next"}
                title="The order agreed with set_next"
                onClick={() => (listShown === "next" ? setListShown(null) : openList("next"))}
              >
                <span className="toolbtn__main">
                  <NextIcon />
                </span>
                <span className="toolbtn__sub">Next</span>
              </button>
              <button
                className="toolbtn"
                data-on={listShown === "view"}
                aria-label="Settings"
                title="Settings"
                onClick={() => (listShown === "view" ? setListShown(null) : openList("view"))}
              >
                <span className="toolbtn__main">
                  <GearIcon />
                </span>
                <span className="toolbtn__sub">Settings</span>
              </button>
            </div>
          )}
        </div>
        {settingsOpen && narrow && (
          <>
            <div className="settings__backdrop" onClick={() => setMenu(null)} />
            <div className="settings" role="dialog" aria-label="Settings">
              {viewSettings}
              <div className="settings__divider" />
              {moreSettings}
            </div>
          </>
        )}
      </header>

      {/* The pane docks on a wide screen, in every view (see `.body .pane` in the styles): the view narrows
          beside it rather than hiding under it. The graph floated it until VIEW-76, which only helped a pane short
          enough to leave canvas showing beside it, rarely the case, and made every camera move allow for a pane
          over part of the canvas (VIEW-69); docked, the canvas is just the part you can see. */}
      <div className="body" data-pane={paneOpen ? "open" : undefined}>
        <div className="graph">
          {/* The page the hash names, over the view, which stays mounted underneath so its canvas keeps its zoom. */}
          {shownPage !== undefined && page !== null && (
            <div className="host-page">
              <shownPage.Page route={page.route} hrefOf={hrefOf} apiBase={`/${shownPage.key}/`} token={writeToken()} theme="dark" />
            </div>
          )}
          {/* Why the graph is empty, said out loud. Rendered over the (empty) canvas rather than instead of it,
              so the toolbar and its switcher stay put and the fix is one click away. */}
          {/* A host that can fill an empty plan says how, in place of the notice (VIEW-24). */}
          {plan.projects.length === 0 && EmptyPlan !== undefined ? (
            <div className="graph__notice">
              <EmptyPlan reload={reload} />
            </div>
          ) : selection.notice !== null && !(view === "calendar" && allProjects) ? (
            <div className="graph__notice">{selection.notice}</div>
          ) : (
            // An empty calendar looks broken unless it says why. Most items have no date, by design (`CAL-1`).
            // Not while the notice above says why: "nothing has a date" would blame the dates for what the filters hid.
            view === "calendar" &&
            viewNotice === null &&
            datedCount === 0 && (
              <div className="graph__notice">
                {calendarDates === "planned" ? (
                  <>
                    Nothing here has a date yet. Give an item a <code>due</code> (or a <code>start</code>) with{" "}
                    <code>edit_item</code> and it appears on the calendar.
                    {/* Every item has the other two, so they are a way to see the plan here meanwhile. */}
                    <div className="graph__notice-actions">
                      <button className="chip" onClick={() => setCalendarDates("created")}>
                        Show when items were filed
                      </button>
                      <button className="chip" onClick={() => setCalendarDates("updated")}>
                        Show when they last changed
                      </button>
                    </div>
                  </>
                ) : (
                  // Only a source whose items carry no timestamps.
                  <>Nothing here records when it was {calendarDates === "created" ? "filed" : "last changed"}.</>
                )}
              </div>
            )
          )}
          {viewNotice !== null && (
            <div className="graph__notice">
              {viewNotice.filtered ? (
                <>
                  {viewNotice.hidden === 1 ? "The only item is" : `All ${viewNotice.hidden} items are`} hidden by the view
                  filters ({viewNotice.reasons.join(", ")}).
                  <div className="graph__notice-actions">
                    <button
                      className="chip"
                      onClick={() => {
                        setHiddenStatuses(new Set());
                        setHiddenAreas(new Set());
                      }}
                    >
                      Show everything
                    </button>
                  </div>
                </>
              ) : (
                <>
                  No items yet. Create one with <code>create_item</code> and it appears here.
                </>
              )}
            </div>
          )}
          {/* Collapsed, the agreed order is a button floating where the panel was, rather than a toolbar chip: it
              keeps the count on screen, so closing the panel does not hide that an order exists, and it costs the
              toolbar nothing. */}
          {/* The floating controls at the canvas's top left, in one row: the project switcher and, on a phone, the
              agreed order. */}
          {/* Not on the board, which has the agreed order as a lane of its own and these in its corner. On a wide screen
              the project switcher leads the row (the sidebar keeps only the logo), so the row is there with no
              project chosen too, which is when the switcher is needed. */}
          {view === "graph" && (project !== null || projectFab) && (
          <div className="fabs">
          {projectFab}
          {narrow && (
            <button
              className="next-fab"
              data-on={listShown === "next"}
              onClick={() => (listShown === "next" ? setListShown(null) : openList("next"))}
              title="The order agreed with set_next"
            >
              Next<span className="chip__count">{nextTiles.next.length}</span>
            </button>
          )}
          </div>
          )}
          {view === "board" && project !== null ? (
            <Board
              corner={
                <>
                  {projectFab}
                </>
              }
              group={boardGroup}
              items={visibleItems}
              areas={areas}
              hiddenStatuses={hiddenStatuses}
              next={next.map((item) => item.id)}
              colours={colours}
              areaName={areaName}
              selectedId={selectedId}
              reveal={reveal}
              onRevealed={() => setReveal(null)}
              onSelect={(ref) => {
                setSelectedId(ref);
                setCameFrom(null);
              }}
            />
          ) : view === "plan" && project !== null ? (
            <PlanTree
              corner={projectFab}
              projects={plan.projects}
              project={project.key}
              colours={coloursByProject}
              progress={progressByRef}
              hiddenStatuses={hiddenStatuses}
              selected={selectedId === null ? null : { project: project.key, ref: selectedId }}
              reveal={reveal}
              onRevealed={() => setReveal(null)}
              onPick={pickFromPlan}
              onOpenArea={openAreaFromPlan}
            />
          ) : view === "calendar" ? (
            <Calendar
              entries={calendarEntries}
              multiProject={allProjects}
              focus={calendarFocus}
              projects={
                allProjects
                  ? plan.projects.map((p) => ({
                      key: p.key,
                      name: p.name,
                      colour: projectColours[p.key]!,
                      hidden: hiddenProjects.has(p.key),
                      toggle: () => setHiddenProjects((set) => toggle(set, p.key)),
                    }))
                  : undefined
              }
              dates={calendarDates}
              onDates={setCalendarDates}
              // The calendar's own Next button only on a phone: a wide screen has it in the sidebar (VIEW-73).
              nextList={
                !narrow
                  ? undefined
                  : { count: nextTiles.next.length, open: listShown === "next", toggle: () => (listShown === "next" ? setListShown(null) : openList("next")) }
              }
              selected={project && selectedId ? { project: project.key, ref: selectedId } : null}
              onSelect={selectInProject}
            />
          ) : (
              <ProgressByRef.Provider value={progressByRef}>
              <ReactFlow
                // Only what's on screen is mounted (off by default in React Flow): a graph of several plans holds
                // hundreds of cards, and zoomed in most are off screen (`VIEW-78`).
                onlyRenderVisibleElements
                nodes={drawnNodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={handleNodesChange}
                onEdgesChange={onEdgesChange}
                onInit={(instance) => {
                  flow.current = instance;
                  setFlowReady(true);
                }}
                onNodeClick={onNodeClick}
                onNodeDoubleClick={onNodeDoubleClick}
                zoomOnDoubleClick={false}
                onNodeMouseEnter={onNodeMouseEnter}
                onNodeMouseLeave={onNodeMouseLeave}
                onEdgeMouseEnter={onEdgeMouseEnter}
                onEdgeMouseLeave={onEdgeMouseLeave}
                // A click on the map's empty ground closes whatever the pane holds, not only an item: an area, Next, the
                // view settings or search, so the background means "back to the map" whichever was open.
                onPaneClick={() => {
                  setSelectedId(null);
                  setSelectedEdgeId(null);
                  setAreaShown(null);
                  setListShown(null);
                  setCameFrom(null);
                }}
                onEdgeClick={(_event, edge) => setSelectedEdgeId((current) => (current === edge.id ? null : edge.id))}
                nodesDraggable={moving}
                // Resize handles show only in move mode too (styles.css), since a resize is a move of one edge.
                // Far out, the cards give way to their areas' pictures (`VIEW-78`).
                className={[moving ? "is-moving" : "", far ? "graph--far" : ""].filter(Boolean).join(" ") || undefined}
                // Nothing here creates a dependency from a drag, so a handle that starts one only invites a
                // gesture that goes nowhere, and on a touch screen catches pans meant for the canvas.
                nodesConnectable={false}
                fitView
                snapToGrid
                snapGrid={[GRID, GRID]}
                // Far enough out to see a few hundred items at once: the map is where you find things, and a
                // floor that stops short of the whole of it hides exactly the overview it exists for.
                minZoom={0.05}
                maxZoom={1.75}
                // React Flow's credit, shown as its MIT licence asks of anyone not on Pro: in the bottom right corner,
                // under the controls and the minimap, as a map's credit sits (styles.css).
                attributionPosition="bottom-right"
              >
                <Background gap={GRID} color="#232a33" />
                <ZoomFade onFar={setFar} />
                <PanFromEdges />
                <Copyright />
                {minimap === "shown" && (
                <MiniMap
                  pannable
                  zoomable
                  // An overview sits exactly over its area, so drawing it too would only paint the same box twice.
                  nodeColor={(node) => (node.type === "overview" || node.type === "frame" ? "transparent" : ((node.data as { colour?: string }).colour ?? "#2b3644"))}
                  nodeStrokeColor="#0b0f14"
                  nodeBorderRadius={4}
                  maskColor="rgba(11,15,20,0.6)"
                />
                )}
                {/* Without React Flow's own padlock: the view settings' lock is the one that means something here, and
                    a second, different lock beside the zoom buttons would contradict it. */}
                {/* Bottom right, close in to the corner, so they cover as little of the map as it is fitted
                    as they can: bottom left, they sat over the cards of the plan's first area. */}
                <Controls showInteractive={false} position="bottom-right">
                  <ControlButton
                    onClick={() => setMinimap(minimap === "shown" ? "hidden" : "shown")}
                    title={minimap === "shown" ? "Hide the minimap" : "Show the minimap"}
                    aria-label={minimap === "shown" ? "Hide the minimap" : "Show the minimap"}
                  >
                    <MapIcon />
                  </ControlButton>
                  {/* Move mode (VIEW-54), the only time cards and boxes drag or resize: with the other ways of handling
                      the map rather than floating over it (VIEW-73). Lit while on. */}
                  <ControlButton
                    onClick={() => setMoving(!moving)}
                    title={moving ? "Done moving (Esc)" : "Move and resize cards and areas"}
                    aria-label="Move"
                    aria-pressed={moving}
                  >
                    <MoveIcon />
                  </ControlButton>
                  {/* Lay the map out afresh, with the other ways of handling it, under move mode. One click from the
                      canvas rather than inside the settings, so it asks first, beside the button: it forgets every
                      position, and getting them back means git. */}
                  <div className="reset-control">
                    <ControlButton
                      onClick={() => setConfirmingReset(!confirmingReset)}
                      title="Reset the layout: lay the map out afresh"
                      aria-label="Reset layout"
                      aria-expanded={confirmingReset}
                    >
                      <ResetIcon />
                    </ControlButton>
                    {confirmingReset && (
                      <div className="reset-confirm" role="group" aria-label="Reset layout?">
                        <span>Reset layout?</span>
                        <button
                          className="reset-confirm__yes"
                          aria-label="Reset"
                          title="Lay the map out afresh, forgetting where everything was"
                          onClick={() => {
                            setConfirmingReset(false);
                            resetLayout();
                          }}
                        >
                          ✓
                        </button>
                        <button className="reset-confirm__no" aria-label="Cancel" title="Keep the layout" onClick={() => setConfirmingReset(false)}>
                          ✕
                        </button>
                      </div>
                    )}
                  </div>
                </Controls>
              </ReactFlow>
              </ProgressByRef.Provider>
          )}
        </div>

        {/* The pane docks beside the view on a wide screen and floats over it on a phone, which has no room to
            share; floating, it is only as tall as what it holds, so a short one leaves the view below it showing. */}
        {paneOpen && (
          <div className="pane" ref={paneRef} style={{ width: paneWidth }}>
            <div className="pane__resize" onPointerDown={startResize} title="Drag to resize" aria-hidden="true" />
        {selected && (
          <aside className="detail">
            <div className="detail__head">
              <div>
                {cameFrom !== null && (
                  <button
                    className="detail__close detail__back"
                    onClick={() => goBack(cameFrom)}
                    aria-label={`Back to ${cameFromLabel(cameFrom)}`}
                    title={`Back to ${cameFromLabel(cameFrom)}`}
                  >
                    ‹
                  </button>
                )}
                <span className="detail__id" style={{ color: colours[selected.area] }}>
                  {selected.id}
                </span>
                {project && <StatusPicker projectKey={project.key} ref_={selected.id} status={selected.status} reload={reload} />}
              </div>
              <div className="detail__tools">
                <button
                  className="detail__icon"
                  aria-label="Show this item in"
                  aria-haspopup="menu"
                  aria-expanded={itemMenu}
                  title="Show it in the graph, calendar, board or plan"
                  onClick={() => setItemMenu((open) => !open)}
                >
                  <MoreIcon />
                </button>
                <button className="detail__close" onClick={() => setSelectedId(null)} aria-label="Close">
                  ×
                </button>
                {itemMenu && (
                  <>
                    <div className="settings__backdrop" onClick={() => setItemMenu(false)} />
                    <div className="item-menu" role="menu" aria-label="Show this item in">
                      {/* Into the agreed order or out of it (VIEW-46): only where the page can write, and not for a
                          finished or `context` item (not open work), which the list drops on read anyway. */}
                      {project !== null && canWrite() && STATUSES[selected.status].open && (
                        <button
                          role="menuitem"
                          className="item-menu__row"
                          onClick={() => {
                            const listed = next.some((item) => item.id === selected.id);
                            setItemMenu(false);
                            setInNext(project.key, selected.id, !listed)
                              .catch((problem: unknown) => window.alert(problem instanceof Error ? problem.message : String(problem)))
                              .finally(reload);
                          }}
                        >
                          <span className="item-menu__glyph" aria-hidden="true">
                            {next.some((item) => item.id === selected.id) ? "−" : "+"}
                          </span>
                          {next.some((item) => item.id === selected.id)
                            ? `Remove from Next (#${next.findIndex((item) => item.id === selected.id) + 1})`
                            : "Add to Next"}
                        </button>
                      )}
                      {VIEWS.map((target) => {
                        // Only a dated item (or a finished one, which dates itself) has a day to land on.
                        const undated = target === "calendar" && spanBy(selected, calendarDates) === null;
                        return (
                          <button
                            key={target}
                            role="menuitem"
                            className="item-menu__row"
                            disabled={undated}
                            title={undated ? "It has no date, so it is not on the calendar" : undefined}
                            onClick={() => showIn(selected, target)}
                          >
                            {VIEW_ICONS[target]()}
                            {`Show ${target === "graph" || target === "plan" ? "in" : "on"} the ${target}`}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
            {/* The title in full (VIEW-44): the card on the graph clamps it, and on a narrow screen the pane covers
                the card, so without it nothing here said which item you were reading. */}
            <h2 className="detail__title">{selected.title}</h2>
            {/* When it was filed and last touched (`VIEW-79.4`), as a caption: here rather than on the card, where a
                taller card would move every map. */}
            {(selected.created !== undefined || selected.updated !== undefined) && (
              <div className="detail__dates">
                {[selected.created && `Created ${fmtInstant(selected.created)}`, selected.updated && selected.updated !== selected.created && `modified ${fmtInstant(selected.updated)}`]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {(selected.start !== undefined || selected.due !== undefined) && (
              <div className="detail__planned">
                {[selected.start && `starts ${fmtDay(selected.start)}`, selected.due && `due ${fmtDay(selected.due)}`].filter(Boolean).join(", ")}
              </div>
            )}
            <div className="detail__doc">
              {loaded !== null ? (
                <ReferencedBody body={loaded.body} references={loaded.references} />
              ) : (
                <p className="detail__pending">
                  {detail !== null && "state" in detail && detail.state === "missing"
                    ? "This item is no longer in the plan."
                    : detail !== null && "state" in detail && detail.state === "failed"
                      ? "Could not load this item. Try reopening it."
                      : "Loading…"}
                </p>
              )}
            </div>
            {/* First below the prose: what has to be done before it, each with its status and title. A dependency
                naming another project opens it on the item, as a calendar entry from another project does (a push's
                work often lives in a nested plan, PROJ-16). */}
            {/* Keyed by the item, so a row unfolded in one item's list is not still open in the next one's (the pane
                is reused across items). The section's own fold comes from `sectionProps` and is kept on purpose. The
                two lists are siblings, so each key also names its list: sharing one, React lost track of which was
                which, and moving between items left stale "Depends on" sections stacked in the pane. */}
            {selected.deps.length > 0 && (
              <ItemList
                key={`deps:${scope}:${selected.id}`}
                title="Depends on"
                refs={selected.deps}
                {...itemListRows}
                {...sectionProps("dependencies")}
              />
            )}
            {/* Then what it is made of (VIEW-85), which otherwise shows only as the box framing them on the graph. */}
            {childrenOf(selected.id).length > 0 && (
              <ItemList
                key={`sub-items:${scope}:${selected.id}`}
                title="Sub-items"
                refs={childrenOf(selected.id)}
                {...itemListRows}
                {...sectionProps("sub-items")}
              />
            )}
            {/* Below the prose and above the attachments: the body is the item's settled reasoning, and its
                measurements are evidence about it, which is the slot attachments already established. */}
            {project && <Metrics metrics={project.metrics.get(selected.id) ?? EMPTY} {...sectionProps("metrics")} />}
            {project && (
              <Attachments
                {...sectionProps("images")}
                projectKey={project.key}
                ref_={selected.id}
                images={loaded?.attachments ?? EMPTY}
                uploadsDisabled={plan.uploadsDisabled}
                reload={reload}
              />
            )}
            {/* Last: the running record of why the item moved, below what is settled about it (VIEW-5). */}
            {loaded !== null && <Comments comments={loaded.comments} {...sectionProps("comments")} />}
          </aside>
        )}
        {!selected && areaShown !== null && project !== null && (
          <AreaPane
            area={areaShown}
            name={project.areaInfo[areaShown]?.name}
            description={project.areaInfo[areaShown]?.description}
            colour={colours[areaShown]}
            items={items.filter((item) => item.area === areaShown)}
            next={next.flatMap((item, index) => (item.area === areaShown ? [{ item, position: index + 1 }] : []))}
            hidden={hiddenHere}
            onPick={(item) => {
              goToItem(item);
              setCameFrom({ area: areaShown });
            }}
            onZoom={() => zoomToArea(areaShown)}
            onClose={() => setAreaShown(null)}
          />
        )}
        {!selected && areaShown === null && listShown === "view" && (
          <aside className="detail" aria-label="Settings">
            <div className="detail__head">
              <span className="detail__id">Settings</span>
              <button className="detail__close" onClick={() => setListShown(null)} aria-label="Close">
                ×
              </button>
            </div>
            <div className="settings settings--pane">
              {viewSettings}
              <div className="settings__divider" />
              {moreSettings}
            </div>
          </aside>
        )}
        {!selected && areaShown === null && listShown === "next" && project !== null && (
          <NextPane
            key={project.key}
            board={nextTiles}
            project={project.key}
            projectName={project.name}
            // A lane's rows go where the item pane's do, except that one of this project's is opened as from Next, so
            // its pane offers the way back to the list.
            rows={{ ...itemListRows, pick: pickRowFromNext }}
            onPick={pickFromNext}
            onClose={() => setListShown(null)}
          />
        )}
        {!selected && areaShown === null && listShown === "search" && project !== null && (
          <Search
            projectKey={project.key}
            colours={colours}
            hidden={hiddenHere}
            titleOf={(ref) => items.find((item) => item.id === ref)?.title}
            query={searchQuery}
            onQuery={setSearchQuery}
            onPick={pickHit}
            onClose={() => setListShown(null)}
          />
        )}
          </div>
        )}
      </div>
      <UpdateToast />
    </div>
  );
}

const PANE_WIDTH_KEY = "attraverso.pane.width";
/** Which list the pane was left showing, or "none". */
const LIST_KEY = "attraverso.pane.list";
const PANE_DEFAULT_WIDTH = 420;
const PANE_MIN_WIDTH = 300;

/** Two layouts place every node in the same spot, whatever order their keys came in: a layout read back from the
 *  plan file is in the file's order, and one laid out here is in the graph's, and neither difference is a move. */
function sameLayout(a: LayoutMemory, b: LayoutMemory): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => b[key] !== undefined && a[key]!.x === b[key]!.x && a[key]!.y === b[key]!.y);
}
