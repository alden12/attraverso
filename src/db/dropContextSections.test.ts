/**
 * Migration 0018 (`CTX-19.2`) against a database that holds context sections, as the cloud's does: everything else
 * only ever runs it over an empty table, since PGlite is built fresh on every load. The rows here are shaped like
 * real ones (a protocol, sections in a set order, a blank one, sourced claims, an `ABOUT` item already there, a
 * second project, and a third that already has some of its sections as items), so what it checks is what a durable
 * database comes out of the upgrade with.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { PgDialect, type PgSession } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bundledMigrations } from "./bundledMigrations";

const AT = "2026-11-20T10:00:00.000Z";

/** Every migration before 0018, then rows written the way the old code wrote them, then 0018 alone. */
async function upgraded() {
  const client = new PGlite();
  const db = drizzle(client);
  const all = await bundledMigrations();
  const session = db._.session as unknown as PgSession;
  await new PgDialect().migrate(all.slice(0, 18), session, { migrationsFolder: "(bundled)" });

  await client.exec(`
    INSERT INTO users (id, issuer, subject, created_at) VALUES ('u1', 'local', 'local', '${AT}');
    INSERT INTO projects (id, key, owner_id, name, type, status, created_at, updated_at) VALUES
      ('p1', 'apm', 'u1', 'AI PM', 'software', 'active', '${AT}', '${AT}'),
      ('p2', 'other', 'u1', 'Other', 'software', 'active', '${AT}', '${AT}'),
      ('p3', 'done', 'u1', 'Converted', 'software', 'active', '${AT}', '${AT}');
    -- An ABOUT-3 already in p1, deleted: a tombstone still holds its number.
    INSERT INTO items (id, project_id, ref, area_key, sort_path, title, body, status, created_at, updated_at, deleted_at) VALUES
      ('i3', 'p1', 'ABOUT-3', 'ABOUT', '000003', 'An older about', NULL, 'done', '${AT}', '${AT}', '${AT}'),
      ('d1', 'p1', 'DATA-1', 'DATA', '000001', 'schema', 'The schema [ref own1].', 'to-do', '${AT}', '${AT}', NULL),
      -- p3 ran the newer code before migrating: its protocol and Notes are items already, beside the sections they were
      -- (Notes word for word, bar the trailing newline a YAML block keeps). Its Goal item says something else, so it is
      -- not the section's copy; its Background item is deleted, so the section of that title converts as it is.
      ('c1', 'p3', 'ABOUT-1', 'ABOUT', '000001', 'Protocol: How to work on this project', 'New protocol [ref pn1].', 'context', '${AT}', '${AT}', NULL),
      ('c2', 'p3', 'ABOUT-2', 'ABOUT', '000002', 'Goal', 'New goal.', 'context', '${AT}', '${AT}', NULL),
      ('c3', 'p3', 'ABOUT-3', 'ABOUT', '000003', 'Background', 'Gone.', 'context', '${AT}', '${AT}', '${AT}'),
      ('c4', 'p3', 'ABOUT-4', 'ABOUT', '000004', 'Notes', E'Same text [ref nt1].\n', 'context', '${AT}', '${AT}', NULL);
    UPDATE projects SET protocol_item_id = 'c1' WHERE id = 'p3';
    INSERT INTO context_sections (id, project_id, heading, content, sort_order, created_at, updated_at) VALUES
      ('s1', 'p1', 'Goal', 'Durable memory.', 1, '${AT}', '2026-11-21T00:00:00.000Z'),
      ('s2', 'p1', 'protocol', 'Call get_project first [ref pr1].', 0, '${AT}', '${AT}'),
      ('s3', 'p1', 'The storage model', 'YAML is the source of truth [ref yaml1].', 2, '${AT}', '${AT}'),
      ('s4', 'p1', 'Empty', '   ', 3, '${AT}', '${AT}'),
      ('s5', 'p2', 'Goal', 'Something else.', 0, '${AT}', '${AT}'),
      ('s6', 'p3', 'protocol', 'Old protocol [ref po1].', 0, '${AT}', '${AT}'),
      ('s7', 'p3', 'Goal', 'Old goal [ref go1].', 1, '${AT}', '${AT}'),
      ('s8', 'p3', 'Background', 'Old background.', 2, '${AT}', '${AT}'),
      ('s9', 'p3', 'Notes', 'Same text [ref nt1].', 3, '${AT}', '${AT}');
    INSERT INTO source_references (id, project_id, key, section_id, item_id, source, detail, quoted_text, actor, recorded_at) VALUES
      ('r1', 'p1', 'yaml1', 's3', NULL, 'user', 'the words', 'YAML is the source of truth', 'test', '${AT}'),
      ('r2', 'p1', 'pr1', 's2', NULL, 'docs', 'CLAUDE.md', 'Call get_project first', 'test', '${AT}'),
      ('r3', 'p1', 'own1', NULL, 'd1', 'test', 'yarn verify', 'schema', 'test', '${AT}'),
      ('r4', 'p3', 'pn1', NULL, 'c1', 'test', 'yarn verify', 'New protocol', 'test', '${AT}'),
      ('r5', 'p3', 'po1', 's6', NULL, 'test', 'yarn verify', 'Old protocol', 'test', '${AT}'),
      ('r6', 'p3', 'go1', 's7', NULL, 'test', 'yarn verify', 'Old goal', 'test', '${AT}'),
      ('r8', 'p3', 'nt1', 's9', NULL, 'test', 'yarn verify', 'Same text', 'test', '${AT}');
  `);

  await new PgDialect().migrate(all, session, { migrationsFolder: "(bundled)" });
  return { client, db };
}

describe("migration 0018: context sections become context items", () => {
  it("turns each section into a context item in ABOUT, after the tombstone, the protocol first", async () => {
    const { client, db } = await upgraded();
    const rows = await db.execute<{ project_id: string; ref: string; sort_path: string; title: string; body: string | null; status: string; updated_at: string }>(
      sql`SELECT project_id, ref, sort_path, title, body, status, updated_at FROM items WHERE status = 'context' AND project_id IN ('p1', 'p2') ORDER BY project_id, sort_path`,
    );
    expect(rows.rows.map(({ project_id, ref, sort_path, title, body, status }) => [project_id, ref, sort_path, title, body, status])).toEqual([
      ["p1", "ABOUT-4", "000004", "Protocol: How to work on this project", "Call get_project first [ref pr1].", "context"],
      ["p1", "ABOUT-5", "000005", "Goal", "Durable memory.", "context"],
      ["p1", "ABOUT-6", "000006", "The storage model", "YAML is the source of truth [ref yaml1].", "context"],
      ["p1", "ABOUT-7", "000007", "Empty", null, "context"],
      ["p2", "ABOUT-1", "000001", "Goal", "Something else.", "context"],
    ]);
    // Its own dates, not the migration's.
    expect(rows.rows.find((row) => row.ref === "ABOUT-5" && row.project_id === "p1")?.updated_at).toBe("2026-11-21T00:00:00.000Z");
    await client.close();
  });

  it("points the project at its protocol, and names the area where it had no row", async () => {
    const { client, db } = await upgraded();
    const projects = await db.execute<{ id: string; ref: string | null }>(
      sql`SELECT p.id, i.ref FROM projects p LEFT JOIN items i ON i.id = p.protocol_item_id ORDER BY p.id`,
    );
    expect(projects.rows).toEqual([
      { id: "p1", ref: "ABOUT-4" },
      { id: "p2", ref: null }, // no protocol section, so none to point at
      { id: "p3", ref: "ABOUT-1" }, // its own, left as it was
    ]);
    const areas = await db.execute<{ project_id: string; name: string }>(sql`SELECT project_id, name FROM areas WHERE key = 'ABOUT' ORDER BY project_id`);
    expect(areas.rows).toEqual([
      { project_id: "p1", name: "About" },
      { project_id: "p2", name: "About" },
      { project_id: "p3", name: "About" },
    ]);
    await client.close();
  });

  it("moves each section's references to its item, keyed as they were, and leaves an item's alone", async () => {
    const { client, db } = await upgraded();
    const refs = await db.execute<{ id: string; key: string; ref: string }>(
      sql`SELECT r.id, r.key, i.ref FROM source_references r JOIN items i ON i.id = r.item_id ORDER BY r.id`,
    );
    expect(refs.rows).toEqual([
      { id: "r1", key: "yaml1", ref: "ABOUT-6" },
      { id: "r2", key: "pr1", ref: "ABOUT-4" },
      { id: "r3", key: "own1", ref: "DATA-1" },
      { id: "r4", key: "pn1", ref: "ABOUT-1" }, // a skipped section's (r5, r8) went with it
      { id: "r6", key: "go1", ref: "ABOUT-5" }, // a differing Goal converted, its reference with it
    ]);
    await client.close();
  });

  it("skips only a section already converted, and keeps one whose same-titled item says something else", async () => {
    const { client, db } = await upgraded();
    const rows = await db.execute<{ ref: string; title: string; body: string | null; deleted: boolean }>(
      sql`SELECT ref, title, body, deleted_at IS NOT NULL AS deleted FROM items WHERE project_id = 'p3' ORDER BY sort_path`,
    );
    expect(rows.rows).toEqual([
      { ref: "ABOUT-1", title: "Protocol: How to work on this project", body: "New protocol [ref pn1].", deleted: false },
      { ref: "ABOUT-2", title: "Goal", body: "New goal.", deleted: false },
      { ref: "ABOUT-3", title: "Background", body: "Gone.", deleted: true },
      // The Notes section was this item word for word, so it was skipped rather than converted twice.
      { ref: "ABOUT-4", title: "Notes", body: "Same text [ref nt1].\n", deleted: false },
      // The Goal item says something else, so the section is not its copy: it converts, under a title that does not clash.
      { ref: "ABOUT-5", title: "Goal (section)", body: "Old goal [ref go1].", deleted: false },
      // Only a deleted item had its title, so this one is not a duplicate.
      { ref: "ABOUT-6", title: "Background", body: "Old background.", deleted: false },
    ]);
    await client.close();
  });

  it("drops the table and the column, and the reference check still holds on items", async () => {
    const { client, db } = await upgraded();
    const tables = await db.execute<{ name: string | null }>(sql`SELECT to_regclass('context_sections')::text AS name`);
    expect(tables.rows[0]?.name).toBeNull();
    const columns = await db.execute(sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'source_references' AND column_name = 'section_id'`);
    expect(columns.rows).toHaveLength(0);
    // Removing a moved claim's pointer is refused at commit, as it is for any item.
    await expect(client.exec(`UPDATE items SET body = 'gone' WHERE ref = 'ABOUT-6' AND project_id = 'p1'`)).rejects.toThrow(/yaml1 is live but its pointer/);
    await client.close();
  });
});
