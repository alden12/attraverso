/**
 * Context sections become context items (`CTX-19.2`).
 *
 * A plan file written before the change keeps its sections under `context:` (a heading -> prose map) and their
 * source references under `context_references:`. Neither is written any more, and since 1.0 neither is read on load
 * (`DIST-17`): the loader refuses a file still holding them, as it does `notes:`, and `npx attraverso upgrade` reads
 * it the old way, where this turns them into items, and writes them out as the items they now are.
 *
 * **Pure, and on the parsed plan rather than in the database**, so every way a plan comes in (a file, a cloud
 * import, an adopted export) converts the same way, before anything is inserted, and the rule can be tested with no
 * database at all.
 *
 * - **Every section lands in `ABOUT`** (`CONTEXT_AREA`), numbered after anything already there. One default rather
 *   than a guess per heading: a ref is permanent, so a wrong guess would be worse than an obvious holding place,
 *   and `rename_items` (`MCP-31`) moves each one to the area it belongs in. This repo's own plans were moved that
 *   way, by hand, in the PR that made the change.
 * - **The protocol comes first** and is titled `PROTOCOL_TITLE`, since "protocol" was a reserved heading rather
 *   than a title anyone chose. The project's `protocol` names its ref, which is how it is found from then on.
 * - **The rest keep their order**, which was the map's, heading to title and prose to body.
 * - **A section's references move to its item**, keyed as they were: a pointer key is unique in its project, so
 *   none can collide with an item's.
 */
import { sortPath, uuidv7 } from "../db/ids";
import type { Store } from "./plan";

/** The area a converted section lands in, and where a new project's protocol is seeded. */
export const CONTEXT_AREA = "ABOUT";

/** The protocol's title as an item: the heading it had was a reserved word, not a title. */
export const PROTOCOL_TITLE = "Protocol: How to work on this project";

/** The heading the protocol had as a section (`CTX-9`), still how an old plan file names it. */
export const PROTOCOL_HEADING = "protocol";

type Project = Store["projects"][number];

/** The next free top-level number in an area, counting every item that has ever held one (a renamed item's
 *  tombstone included), since a ref is never reused. */
function nextNumber(project: Project, area: string): number {
  const taken = project.items
    .filter((item) => item.area === area && !item.ref.slice(area.length + 1).includes("."))
    .map((item) => Number(item.ref.slice(area.length + 1)));
  return Math.max(0, ...taken) + 1;
}

/**
 * The project with its context sections turned into `context` items in `ABOUT`, its section references moved onto
 * them, and its `protocol` naming the protocol's item. A project with no sections comes back unchanged, apart from
 * dropping a `context_references` that had nothing to belong to.
 */
export function contextAsItems(project: Project): Project {
  const { context, context_references: references, ...rest } = project;
  const sections = Object.entries(context ?? {});
  if (sections.length === 0) return rest;

  // The protocol first, then the others in the order the file had them.
  // One stable sort rather than two filters: equal keys keep their order, so only the protocol moves.
  const ordered = [...sections].sort(([a], [b]) => Number(b === PROTOCOL_HEADING) - Number(a === PROTOCOL_HEADING));
  const first = nextNumber(project, CONTEXT_AREA);
  const converted = ordered.map(([heading, body], index) => {
    const ref = `${CONTEXT_AREA}-${first + index}`;
    const sourced = references?.[heading];
    return {
      ref,
      area: CONTEXT_AREA,
      title: heading === PROTOCOL_HEADING ? PROTOCOL_TITLE : heading,
      status: "context",
      sort_path: sortPath(ref),
      ...(body.trim() === "" ? {} : { body }),
      id: uuidv7(),
      // When the plan last changed, the nearest thing to when these were written that the file records.
      created_at: project.updated_at,
      updated_at: project.updated_at,
      ...(sourced !== undefined ? { references: sourced } : {}),
    };
  });
  const protocol = ordered[0]?.[0] === PROTOCOL_HEADING ? converted[0]!.ref : undefined;
  // The area gets a name the first time, so the map shows "About" rather than a bare key.
  const named = rest.areas.some((area) => area.key === CONTEXT_AREA);
  const area = {
    key: CONTEXT_AREA,
    name: "About",
    description: "What is known about the project as a whole: how to work on it, what it is for, and its background.",
    sort_order: Math.max(-1, ...rest.areas.map((existing) => existing.sort_order)) + 1,
    id: uuidv7(),
    created_at: project.updated_at,
  };
  return {
    ...rest,
    ...(named ? {} : { areas: [...rest.areas, area] }),
    ...(rest.protocol === undefined && protocol !== undefined ? { protocol } : {}),
    items: [...project.items, ...converted],
  };
}
