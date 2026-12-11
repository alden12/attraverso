/**
 * Context sections as context items (`CTX-19.2`): a heading -> prose map, turned into items with status `context`.
 *
 * Two callers have sections rather than items: the upgrade, for a 0.x plan file's `context:` (`upgradeShapes.ts`),
 * and the site's workbook, whose Context sheet is a heading per row because that is how a person fills in a
 * spreadsheet. The loader has neither: a plan file holds items.
 *
 * - **Every section lands in `ABOUT`** (`CONTEXT_AREA`), numbered after anything already there (a renamed item's
 *   tombstone included, since a ref is never reused). One default rather than a guess per heading: a ref is
 *   permanent, so a wrong guess would be worse than an obvious holding place, and `rename_items` (`MCP-31`) moves
 *   each one to the area it belongs in.
 * - **The protocol comes first** and is titled `PROTOCOL_TITLE`, since "protocol" was a reserved heading rather
 *   than a title anyone chose; its ref is returned for the project's `protocol`.
 * - **The rest keep their order**, which was the map's, heading to title and prose to body.
 *
 * **Pure, on the plan's shape rather than in the database**, so the rule is tested with no database at all.
 */
import { sortPath, uuidv7 } from "../db/ids";

/** The area a converted section lands in, and where a new project's protocol is seeded. */
export const CONTEXT_AREA = "ABOUT";

/** The protocol's title as an item: the heading it had was a reserved word, not a title. */
export const PROTOCOL_TITLE = "Protocol: How to work on this project";

/** The heading the protocol had as a section (`CTX-9`), still how the section interface names it. */
export const PROTOCOL_HEADING = "protocol";

/** What the sections are added to: enough of a project to number after its items and order after its areas. */
export interface SectionTarget {
  items: { ref: string; area: string }[];
  areas: { key: string; sort_order: number }[];
  /** When the sections were written, or the nearest thing to it the source records. */
  at: string;
  /** A new row's id from what it is (`item:ABOUT-1`, `area:ABOUT`): a fresh UUIDv7 unless the caller's ids are stable,
   *  as the workbook's are, so reading the same sheet twice gives the same plan. */
  idOf?: (what: string) => string;
}

/** The next free top-level number in an area, counting every item that has ever held one. */
function nextNumber(items: SectionTarget["items"], area: string): number {
  const taken = items.filter((item) => item.area === area && !item.ref.slice(area.length + 1).includes(".")).map((item) => Number(item.ref.slice(area.length + 1)));
  return Math.max(0, ...taken) + 1;
}

/**
 * The sections as context items in `ABOUT`, each with the heading it came from (for whatever the caller keys by
 * heading, such as a section's references); the `ABOUT` area's row when the target hasn't one, so the map shows
 * "About" rather than a bare key; and the protocol's ref when there was a protocol section.
 */
export function sectionsAsItems(sections: Record<string, string>, target: SectionTarget) {
  const idOf = target.idOf ?? (() => uuidv7());
  // The protocol first, then the others in the order the map had them: one stable sort, so only the protocol moves.
  const ordered = Object.entries(sections).sort(([a], [b]) => Number(b === PROTOCOL_HEADING) - Number(a === PROTOCOL_HEADING));
  const first = nextNumber(target.items, CONTEXT_AREA);
  const items = ordered.map(([heading, body], index) => {
    const ref = `${CONTEXT_AREA}-${first + index}`;
    const item = {
      ref,
      area: CONTEXT_AREA,
      title: heading === PROTOCOL_HEADING ? PROTOCOL_TITLE : heading,
      status: "context",
      sort_path: sortPath(ref),
      ...(body.trim() === "" ? {} : { body }),
      id: idOf(`item:${ref}`),
      created_at: target.at,
      updated_at: target.at,
    };
    return { heading, item };
  });
  const area =
    items.length === 0 || target.areas.some((existing) => existing.key === CONTEXT_AREA)
      ? null
      : {
          key: CONTEXT_AREA,
          name: "About",
          description: "What is known about the project as a whole: how to work on it, what it is for, and its background.",
          sort_order: Math.max(-1, ...target.areas.map((existing) => existing.sort_order)) + 1,
          id: idOf(`area:${CONTEXT_AREA}`),
          created_at: target.at,
        };
  const protocol = ordered[0]?.[0] === PROTOCOL_HEADING ? items[0]!.item.ref : undefined;
  return { items, area, protocol };
}
