-- CTX-19.2: context sections become context items, and their table goes. Hand-written around drizzle-kit's DDL, which
-- has no way to move data (and whose generated version dropped the foreign key twice, once by CASCADE).
--
-- Locally this does nothing but the DDL: PGlite is built fresh from these migrations on every load, so the table is
-- empty, and a plan file's sections convert as it loads (`contextAsItems`). It matters for a durable database (the
-- cloud's), whose rows arrive as the items a plan file's would: in ABOUT, numbered after anything there (tombstones
-- included, since a ref is never reused), the protocol first and titled as `PROTOCOL_TITLE`, the rest in the order the
-- export wrote them (sort_order, then heading), a blank body as none, and the project pointed at its protocol. A
-- section's source references move to its item, keyed as they were. Two differences, both because a row knows more
-- than a plan file does: an item keeps its section's own dates, where `contextAsItems` has only the project's to
-- stamp, and the area is dated by the migration.
--
-- **A section already converted is skipped, and only then.** The code before this migration reads and writes context
-- items only, so a database that ran it before migrating can hold a section and, beside it, the item it became (a
-- `set_context` re-run, a plan import, a protocol seeded afresh because the project had no pointer). Converting it
-- again would make a duplicate. So a section is left out when its project has a live context item with the same title
-- **and the same text** (both trimmed of whitespace, newlines included, since a body keeps the trailing newline a YAML
-- block ends with; `btrim` alone strips only spaces), and its references go with it, since the item carries its own.
-- A same-titled item that says something different is not its copy: the section still converts, titled "<heading> (section)", with its references, so nothing is lost and the
-- pair is there to tidy by hand (two items sharing a title are what the title lookups refuse, hence the suffix). The
-- protocol is left out whenever the project already points at one: a pointer is a live item (a protocol cannot be
-- deleted), and the old text is what it replaced. `contextAsItems` never meets any of this, because a plan file holds
-- one form or the other.
--
-- The reference check is replaced first, without its section branches, since by commit the table it read is gone.
CREATE OR REPLACE FUNCTION "source_references_check"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  bad text;
BEGIN
  IF current_setting('attraverso.loading_plan', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'items' THEN
    SELECT r.key INTO bad FROM source_references r JOIN items i ON i.id = r.item_id
      WHERE r.item_id = NEW.id AND r.retired_at IS NULL
        AND position('[ref ' || r.key || ']' IN coalesce(i.body, '')) = 0
        AND position('[ref ' || r.key || ':' IN coalesce(i.body, '')) = 0
      LIMIT 1;
  ELSE
    SELECT r.key INTO bad FROM source_references r JOIN items i ON i.id = r.item_id
      WHERE r.project_id = NEW.project_id AND r.key = NEW.key AND r.retired_at IS NULL
        AND position('[ref ' || r.key || ']' IN coalesce(i.body, '')) = 0
        AND position('[ref ' || r.key || ':' IN coalesce(i.body, '')) = 0
      LIMIT 1;
    IF bad IS NULL THEN
      SELECT r.key INTO bad FROM source_references r
        WHERE r.project_id = NEW.project_id AND r.key = NEW.key AND r.retired_at IS NULL
        GROUP BY r.key HAVING count(DISTINCT r.item_id) > 1;
      IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'source reference % has more than one owner', bad USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'source reference % is live but its pointer is not in the text', bad USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- Each section, and the item it becomes. The protocol leads its project, then sort_order and heading as the export had
-- them. A plain temporary table, dropped at the end, rather than ON COMMIT DROP, so it holds however the runner groups
-- statements into transactions.
CREATE TEMP TABLE "section_items" AS
SELECT
  s."id" AS "section_id",
  gen_random_uuid()::text AS "item_id",
  s."project_id",
  base."top" + row_number() OVER (
    PARTITION BY s."project_id" ORDER BY (s."heading" = 'protocol') DESC, s."sort_order", s."heading"
  ) AS "number",
  CASE
    WHEN s."heading" = 'protocol' THEN 'Protocol: How to work on this project'
    WHEN EXISTS (
      SELECT 1 FROM "items" i
      WHERE i."project_id" = s."project_id" AND i."status" = 'context' AND i."title" = s."heading" AND i."deleted_at" IS NULL
    ) THEN s."heading" || ' (section)'
    ELSE s."heading"
  END AS "title",
  CASE WHEN btrim(s."content", E' \t\r\n') = '' THEN NULL ELSE s."content" END AS "body",
  s."heading" = 'protocol' AS "is_protocol",
  s."created_at",
  s."updated_at"
FROM "context_sections" s
JOIN "projects" p ON p."id" = s."project_id"
CROSS JOIN LATERAL (
  SELECT coalesce(max(substring(i."ref" FROM '^ABOUT-([0-9]+)$')::integer), 0) AS "top"
  FROM "items" i
  WHERE i."project_id" = s."project_id" AND i."area_key" = 'ABOUT'
) base
WHERE CASE
  WHEN s."heading" = 'protocol' THEN p."protocol_item_id" IS NULL
  ELSE NOT EXISTS (
    SELECT 1 FROM "items" i
    WHERE i."project_id" = s."project_id" AND i."status" = 'context' AND i."title" = s."heading" AND i."deleted_at" IS NULL
      AND btrim(coalesce(i."body", ''), E' \t\r\n') = btrim(s."content", E' \t\r\n')
  )
END;
--> statement-breakpoint
-- The 6 is `SEGMENT_WIDTH` in `db/ids.ts`, the width `sortPath` pads each segment to.
INSERT INTO "items" ("id", "project_id", "ref", "area_key", "sort_path", "title", "body", "status", "created_at", "updated_at")
SELECT "item_id", "project_id", 'ABOUT-' || "number", 'ABOUT', lpad("number"::text, 6, '0'), "title", "body", 'context', "created_at", "updated_at"
FROM "section_items";
--> statement-breakpoint
-- The area gets a name the first time, as a converted plan file's does.
INSERT INTO "areas" ("id", "project_id", "key", "name", "description", "sort_order", "created_at")
SELECT
  gen_random_uuid()::text,
  p."project_id",
  'ABOUT',
  'About',
  'What is known about the project as a whole: how to work on it, what it is for, and its background.',
  coalesce((SELECT max(a."sort_order") + 1 FROM "areas" a WHERE a."project_id" = p."project_id"), 0),
  to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM (SELECT DISTINCT "project_id" FROM "section_items") p
WHERE NOT EXISTS (SELECT 1 FROM "areas" a WHERE a."project_id" = p."project_id" AND a."key" = 'ABOUT');
--> statement-breakpoint
UPDATE "projects" p SET "protocol_item_id" = si."item_id"
FROM "section_items" si
WHERE si."project_id" = p."id" AND si."is_protocol";
--> statement-breakpoint
UPDATE "source_references" r SET "item_id" = si."item_id", "section_id" = NULL
FROM "section_items" si
WHERE r."section_id" = si."section_id";
--> statement-breakpoint
-- What is left on a section belongs to a true copy that was skipped, and goes with it.
DELETE FROM "source_references" WHERE "section_id" IS NOT NULL;
--> statement-breakpoint
-- The moved references are checked now rather than at commit, since a table with checks still pending can't be
-- altered; then the check is deferred again for whatever runs after this in the same transaction.
SET CONSTRAINTS "source_references_on_rows" IMMEDIATE;
--> statement-breakpoint
SET CONSTRAINTS "source_references_on_rows" DEFERRED;
--> statement-breakpoint
DROP TABLE "section_items";
--> statement-breakpoint
ALTER TABLE "source_references" DROP CONSTRAINT "source_references_one_owner";
--> statement-breakpoint
ALTER TABLE "source_references" DROP CONSTRAINT "source_references_section_id_context_sections_id_fk";
--> statement-breakpoint
DROP INDEX "source_references_section";
--> statement-breakpoint
ALTER TABLE "source_references" DROP COLUMN "section_id";
--> statement-breakpoint
ALTER TABLE "source_references" ALTER COLUMN "item_id" SET NOT NULL;
--> statement-breakpoint
DROP TABLE "context_sections";
