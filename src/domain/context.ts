/**
 * Context, as context items (`CTX-19.2`): what the project knows rather than what it has to do - its protocol, a
 * part of a system, a how-to, a decision's reasoning. These were context sections, prose blocks set by heading in a
 * table of their own; they are now items with status `context` (`CTX-19.1`), so they have a ref to link to, nest,
 * take comments and dependencies, draw on the graph and are found by search with everything else.
 *
 * **This module is the old section interface, kept over items**, because three callers outlive the change: the four
 * context tools (until `CTX-19.3` removes them, a release after Claude Desktop conversations have restarted onto the
 * item tools), the published library's `getSection`/`setSection`, and through it the reviewer, which reads its review
 * rules and reading preferences by heading from whatever release of core it is installed beside. A heading is now a
 * context item's title:
 *
 * - **Reading by title refuses an ambiguous one** rather than picking: titles are not unique the way headings were,
 *   and returning the wrong item's prose would be worse than an error naming both. A ref works too, and writing to
 *   a ref that is not a live context item is refused rather than taken for a new title.
 * - **`protocol` still names the protocol**, whatever its title, because that is how every session has asked for it.
 *   The protocol is found through `projects.protocol_item_id`, not by a reserved title or area.
 * - **Writing a title nobody has creates the item in `ABOUT`** (`CONTEXT_AREA`), the default home for project-wide
 *   knowledge; `rename_items` moves it from there. Writing one that exists edits its body.
 * - **Placement (`after`) is accepted and ignored.** Order is now the refs', and an item moves with `rename_items`,
 *   which is the operation that actually orders things; pretending to reorder would be worse than saying so.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Database } from "../db/client";
import { maybeOne, one } from "../db/rows";
import { items, projects } from "../db/schema";
import { isRef } from "../../scripts/tickets";
import { CONTEXT_AREA, PROTOCOL_HEADING, PROTOCOL_TITLE } from "../serialise/contextItems";
import type { OwnedProjectId } from "./owned";
import { mutate, type Actor } from "./events";
import { createItem, deleteItem, editItem, insertItem, type CreatedItem, type Item, type NewItem } from "./items";
import type { AddedSource, ReferenceChange, SourcesInput } from "./references";

export { CONTEXT_AREA, PROTOCOL_HEADING, PROTOCOL_TITLE };

/** A context item as the section interface shows it: its title as the heading, its body as the content. */
export interface ContextSection {
  id: string;
  ref: string;
  heading: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface SetSection {
  projectId: OwnedProjectId;
  heading: string;
  content: string;
  /** Accepted for old callers and ignored: order is the refs' now (see the file header). */
  after?: string | null;
  /** Sources for claims in the content, keyed by pointer (`CTX-13`). */
  sources?: SourcesInput;
}

/** The section as written, and what the write did to its sourced claims (`CTX-13`). */
export type SetSectionResult = ContextSection & { referenceChanges: ReferenceChange[]; addedSources: AddedSource[]; clearedSources: string[] };

const asSection = (item: Item): ContextSection => ({
  id: item.id,
  ref: item.ref,
  heading: item.title,
  content: item.body ?? "",
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

/** The project's protocol item, or null when it has none (or it was deleted by hand in the file). */
export async function protocolItem(db: Database, projectId: OwnedProjectId): Promise<Item | null> {
  const project = maybeOne(await db.select({ protocolItemId: projects.protocolItemId }).from(projects).where(eq(projects.id, projectId)));
  if (project?.protocolItemId == null) return null;
  return maybeOne(await db.select().from(items).where(and(eq(items.id, project.protocolItemId), isNull(items.deletedAt))));
}

/** Every live context item, the protocol first, then by area and ref: the order the plan lists them in. */
async function contextItems(db: Database, projectId: OwnedProjectId): Promise<Item[]> {
  const rows = await db
    .select()
    .from(items)
    .where(and(eq(items.projectId, projectId), eq(items.status, "context"), isNull(items.deletedAt)))
    .orderBy(asc(items.areaKey), asc(items.sortPath));
  const protocol = await protocolItem(db, projectId);
  return protocol === null ? rows : [protocol, ...rows.filter((row) => row.id !== protocol.id)];
}

/** The context item a heading names: `protocol`, a ref, or a title. Throws on a title two items share. */
async function resolve(db: Database, projectId: OwnedProjectId, heading: string): Promise<Item | null> {
  if (heading === PROTOCOL_HEADING) return protocolItem(db, projectId);
  const all = await contextItems(db, projectId);
  if (isRef(heading)) return all.find((item) => item.ref === heading) ?? null;
  const titled = all.filter((item) => item.title === heading);
  if (titled.length > 1) throw new Error(`"${heading}" is the title of ${titled.map((item) => item.ref).join(" and ")}: name one by its ref`);
  return titled[0] ?? null;
}

export async function listSections(db: Database, projectId: OwnedProjectId): Promise<ContextSection[]> {
  return (await contextItems(db, projectId)).map(asSection);
}

/** Read one by its title (or `protocol`, or a ref), so a caller can revise it from its current content. */
export async function getSection(db: Database, projectId: OwnedProjectId, heading: string): Promise<ContextSection | null> {
  const item = await resolve(db, projectId, heading);
  return item === null ? null : asSection(item);
}

/** Write one by title: edit the context item that has it, or create it in `ABOUT`. */
export async function setSection(db: Database, input: SetSection, actor: Actor): Promise<SetSectionResult> {
  const existing = await resolve(db, input.projectId, input.heading);
  if (existing !== null) {
    const edited = await editItem(db, { projectId: input.projectId, ref: existing.ref, body: input.content, sources: input.sources }, actor);
    return { ...asSection(edited), referenceChanges: edited.referenceChanges, addedSources: edited.addedSources, clearedSources: edited.clearedSources };
  }
  // A ref names an item that exists, so one that resolves to nothing is a mistake (a ticket's ref, a typo, a context
  // item renamed since it was read), never a title: creating `ABOUT-n` titled "MCP-3" would answer it with a
  // duplicate and a success message.
  if (isRef(input.heading)) throw new Error(`no context item ${input.heading}: set_context edits a context item by its ref, and creates one only by title`);
  const fields = { projectId: input.projectId, area: CONTEXT_AREA, body: input.content, status: "context", sources: input.sources };
  const created =
    input.heading === PROTOCOL_HEADING
      ? await createProtocol(db, { ...fields, title: PROTOCOL_TITLE }, actor)
      : await createItem(db, { ...fields, title: input.heading }, actor);
  return { ...asSection(created), referenceChanges: [], addedSources: created.addedSources, clearedSources: created.clearedSources };
}

/**
 * Create the protocol item and point the project at it, in one transaction with an event for each: a protocol
 * item nothing points at is invisible to `get_project`, and the next write of `protocol` would create a second
 * one. That matters most against server Postgres, where no rebuild from the file would ever repair it. A new
 * project's, seeded by `createProjectWithDefaults`, or one whose protocol was deleted by hand in the file.
 */
async function createProtocol(db: Database, input: NewItem, actor: Actor): Promise<CreatedItem> {
  return mutate(db, actor, async (tx) => {
    const { result, event } = await insertItem(tx, input, actor);
    const before = one(await tx.select({ protocolItemId: projects.protocolItemId }).from(projects).where(eq(projects.id, input.projectId)));
    await tx.update(projects).set({ protocolItemId: result.id }).where(eq(projects.id, input.projectId));
    const pointer = { projectId: input.projectId, entityType: "project", entityId: input.projectId, kind: "protocol-changed", before, after: { protocolItemId: result.id } };
    return { result, event: [event, pointer] };
  });
}

/** Delete one by title, as `delete_item` would (the protocol is refused there). Throws if there is no such item. */
export async function deleteSection(db: Database, projectId: OwnedProjectId, heading: string, actor: Actor): Promise<ContextSection> {
  const existing = await resolve(db, projectId, heading);
  if (existing === null) throw new Error(`no context item "${heading}"`);
  return asSection(await deleteItem(db, { projectId, ref: existing.ref }, actor));
}
