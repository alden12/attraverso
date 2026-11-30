/**
 * The event log (DATA-4): every mutation appends one row here, in the same transaction as the change, so an
 * agent editing a project unattended is auditable and reversible. `recordEvent` is called from inside a
 * domain function's transaction, never on its own.
 *
 * `(entityType, entityId)` is the one polymorphic reference the schema reuses to point at any row; it carries
 * no foreign key by necessity, and an event outlives the row it describes. `before`/`after` are opaque JSON
 * the application parses - never queried into with SQL. Locally these rows are later flushed to a separate
 * `events.jsonl`, out of the human-readable plan YAML (IMP-7).
 */
import type { Database, Tx } from "../db/client";
import { events } from "../db/schema";
import type { OwnedProjectId } from "./owned";

/** Who made a change. A plain string for now; a real user id once projects are shared (OPS-4). */
export type Actor = string;

export interface EventInput {
  /** Null only for project creation itself, before a project id exists to scope to. */
  projectId: OwnedProjectId | null;
  entityType: string;
  entityId: string;
  kind: string;
  actor: Actor;
  /** Groups the rows of one domain operation so history and undo act on a unit, not a row. */
  correlationId?: string | null;
  before?: unknown;
  after?: unknown;
}

export async function recordEvent(tx: Tx, event: EventInput): Promise<void> {
  await tx.insert(events).values({
    projectId: event.projectId,
    entityType: event.entityType,
    entityId: event.entityId,
    kind: event.kind,
    actor: event.actor,
    correlationId: event.correlationId ?? null,
    // Serialised here so callers pass plain objects; the column stays opaque text either way.
    before: event.before === undefined ? null : JSON.stringify(event.before),
    after: event.after === undefined ? null : JSON.stringify(event.after),
  });
}

/**
 * Run a mutation in a transaction that MUST produce an event. Every mutating domain function goes through
 * this, which enforces the house rule by construction rather than convention: the body returns its `result`
 * and the `event` to record, so it is impossible to forget the log or to write it outside the transaction.
 * `actor` is threaded in once here, so the body supplies only the rest of the event.
 *
 * Usually one event per call. A body may return several when one operation changes several entities that each
 * need their own history, as renaming a subtree of items does (`MCP-31`): one row per item, sharing a
 * correlation id so history and undo still see one operation. An empty list is refused, so the rule holds.
 */
export async function mutate<T>(
  db: Database,
  actor: Actor,
  body: (tx: Tx) => Promise<{ result: T; event: Omit<EventInput, "actor"> | Omit<EventInput, "actor">[] }>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const { result, event } = await body(tx);
    const list = Array.isArray(event) ? event : [event];
    if (list.length === 0) throw new Error("a mutation must record at least one event");
    for (const each of list) await recordEvent(tx, { ...each, actor });
    return result;
  });
}
