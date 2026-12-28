/**
 * One item in full: its status, title and dates, its prose with its sources, what it depends on and is made of, its
 * readings, images and comments. The viewer docks it beside the graph, the board or the calendar.
 *
 * Apart from `App` so it can be shown with no graph beside it, as the VS Code side bar will (`DIST-28.4`): what it
 * can't know (where a click on a ref goes, the way back, the menu of views) comes from whoever draws it.
 */
import { useEffect, useState, type ReactNode } from "react";
import type { RoadmapItem } from "../scripts/tickets";
import { Attachments } from "./Attachments";
import { Comments } from "./Comments";
import { ItemList, type Rows } from "./ItemList";
import { Metrics } from "./Metrics";
import { ReferencedBody } from "./References";
import { StatusPicker } from "./StatusPicker";
import { fetchItem, type ItemDetail, type Plan, type ProjectPlan } from "./store";

/** Shared so `Attachments` sees the same reference between renders: a fresh `[]` each time would retrigger
 *  the effect that resets the panel, clearing an upload the instant it succeeded. */
const EMPTY: never[] = [];

/** A planned date (`CAL-1`) as a reader says it, "Mon 2 Nov 2026". Formatted in UTC because the date is a day,
 *  not an instant: in local time, midnight UTC is still the previous evening for anyone west of Greenwich. */
const fmtDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** When something happened, "2 Dec 2026, 14:05", in the reader's own time zone, as it is an instant rather than a day. */
const fmtInstant = (at: string): string =>
  new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** A section's fold, by its name. */
export type SectionProps = (name: string) => { open: boolean; onToggle: () => void };

/**
 * Which of the pane's sections are folded. Called by whoever draws the pane rather than in it, so the choice survives
 * the pane unmounting. Images and comments start folded: they sit below the prose, which is what an item is opened to
 * read, and their counts still show on the closed heading, so a folded one says whether it holds anything. Metrics stay
 * open, being one line each.
 */
export function useSections(): SectionProps {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set(["images", "comments"]));
  return (name) => ({
    open: !collapsed.has(name),
    onToggle: () =>
      setCollapsed((set) => {
        const next = new Set(set);
        if (!next.delete(name)) next.add(name);
        return next;
      }),
  });
}

interface Pending {
  ref: string;
  state: "loading" | "missing" | "failed";
}

/**
 * The open item's body, comments and images, fetched when the pane opens it (VIEW-29) rather than carried for
 * every item in the bulk feed. Fetched again whenever the plan reloads (`plan` is a new object then), so an
 * upload, a status change or an edit made elsewhere shows up in the pane too. A slow answer for the previous
 * item is aborted rather than allowed to land on the next one.
 */
function useItemDetail(projectKey: string, ref: string, plan: Plan): Pending | ItemDetail {
  const [detail, setDetail] = useState<Pending | ItemDetail>({ ref, state: "loading" });
  useEffect(() => {
    const abort = new AbortController();
    // Keep showing what is already there for this item while it refreshes, so a reload does not flash "loading".
    setDetail((current) => (current.ref === ref ? current : { ref, state: "loading" }));
    fetchItem(projectKey, ref, abort.signal)
      .then((found) => setDetail(found ?? { ref, state: "missing" }))
      .catch((error: unknown) => {
        if ((error as Error).name !== "AbortError") setDetail({ ref, state: "failed" });
      });
    return () => abort.abort();
  }, [ref, projectKey, plan]);
  // Another item's, for the moment before the effect runs: not this one's to show.
  return detail.ref === ref ? detail : { ref, state: "loading" };
}

const PENDING = {
  loading: "Loading…",
  missing: "This item is no longer in the plan.",
  failed: "Could not load this item. Try reopening it.",
} satisfies Record<Pending["state"], string>;

export function ItemPane({
  item,
  project,
  plan,
  rows,
  sectionProps,
  reload,
  before,
  tools,
}: {
  item: RoadmapItem;
  project: ProjectPlan;
  plan: Plan;
  rows: Rows;
  sectionProps: SectionProps;
  /** After a write from the pane, so the plan in hand is fetched again. */
  reload: () => void;
  /** Ahead of the ref: the way back to where the item was opened from. */
  before?: ReactNode;
  /** At the head's right: a menu, a close button. */
  tools?: ReactNode;
}) {
  const detail = useItemDetail(project.key, item.id, plan);
  const loaded = "body" in detail ? detail : null;
  return (
    <aside className="detail">
      <div className="detail__head">
        <div>
          {before}
          <span className="detail__id" style={{ color: rows.colourOf(item.id) }}>
            {item.id}
          </span>
          <StatusPicker projectKey={project.key} ref_={item.id} status={item.status} reload={reload} />
        </div>
        <div className="detail__tools">{tools}</div>
      </div>
      {/* The title in full (VIEW-44): the card on the graph clamps it, and on a narrow screen the pane covers
          the card, so without it nothing here said which item you were reading. */}
      <h2 className="detail__title">{item.title}</h2>
      {/* When it was filed and last touched (`VIEW-79.4`), as a caption: here rather than on the card, where a
          taller card would move every map. */}
      {(item.created !== undefined || item.updated !== undefined) && (
        <div className="detail__dates">
          {[item.created && `Created ${fmtInstant(item.created)}`, item.updated && item.updated !== item.created && `modified ${fmtInstant(item.updated)}`]
            .filter(Boolean)
            .join(" · ")}
        </div>
      )}
      {(item.start !== undefined || item.due !== undefined) && (
        <div className="detail__planned">
          {[item.start && `starts ${fmtDay(item.start)}`, item.due && `due ${fmtDay(item.due)}`].filter(Boolean).join(", ")}
        </div>
      )}
      <div className="detail__doc">
        {loaded !== null ? (
          <ReferencedBody body={loaded.body} references={loaded.references} />
        ) : (
          <p className="detail__pending">{"state" in detail && PENDING[detail.state]}</p>
        )}
      </div>
      {/* First below the prose: what has to be done before it, each with its status and title. A dependency
          naming another project opens it on the item, as a calendar entry from another project does (a push's
          work often lives in a nested plan, PROJ-16). */}
      {/* Keyed by the item, so a row unfolded in one item's list is not still open in the next one's (the pane
          is reused across items). The section's own fold comes from `sectionProps` and is kept on purpose. The
          two lists are siblings, so each key also names its list: sharing one, React lost track of which was
          which, and moving between items left stale "Depends on" sections stacked in the pane. */}
      {item.deps.length > 0 && (
        <ItemList
          key={`deps:${project.key}:${item.id}`}
          title="Depends on"
          refs={item.deps}
          {...rows}
          {...sectionProps("dependencies")}
        />
      )}
      {/* Then what it is made of (VIEW-85), which otherwise shows only as the box framing them on the graph. */}
      {rows.childrenOf(item.id).length > 0 && (
        <ItemList
          key={`sub-items:${project.key}:${item.id}`}
          title="Sub-items"
          refs={rows.childrenOf(item.id)}
          {...rows}
          {...sectionProps("sub-items")}
        />
      )}
      {/* Below the prose and above the attachments: the body is the item's settled reasoning, and its
          measurements are evidence about it, which is the slot attachments already established. */}
      <Metrics metrics={project.metrics.get(item.id) ?? EMPTY} {...sectionProps("metrics")} />
      <Attachments
        {...sectionProps("images")}
        projectKey={project.key}
        ref_={item.id}
        images={loaded?.attachments ?? EMPTY}
        uploadsDisabled={plan.uploadsDisabled}
        reload={reload}
      />
      {/* Last: the running record of why the item moved, below what is settled about it (VIEW-5). */}
      {loaded !== null && <Comments comments={loaded.comments} {...sectionProps("comments")} />}
    </aside>
  );
}
