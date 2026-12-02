-- CTX-18.1: an edge has a kind, `depends` (every existing row) or `mentions`. Reordered by hand from drizzle-kit's,
-- which made `kind` part of the primary keys before adding the column.
ALTER TABLE "dependencies" ADD COLUMN "kind" text DEFAULT 'depends' NOT NULL;--> statement-breakpoint
ALTER TABLE "scoped_dependencies" ADD COLUMN "kind" text DEFAULT 'depends' NOT NULL;--> statement-breakpoint
ALTER TABLE "dependencies" DROP CONSTRAINT "dependencies_item_id_depends_on_id_pk";--> statement-breakpoint
ALTER TABLE "scoped_dependencies" DROP CONSTRAINT "scoped_dependencies_item_id_target_project_target_ref_pk";--> statement-breakpoint
ALTER TABLE "dependencies" ADD CONSTRAINT "dependencies_item_id_depends_on_id_kind_pk" PRIMARY KEY("item_id","depends_on_id","kind");--> statement-breakpoint
ALTER TABLE "scoped_dependencies" ADD CONSTRAINT "scoped_dependencies_item_id_target_project_target_ref_kind_pk" PRIMARY KEY("item_id","target_project","target_ref","kind");--> statement-breakpoint
CREATE INDEX "scoped_dependencies_target" ON "scoped_dependencies" USING btree ("target_project","target_ref");--> statement-breakpoint
ALTER TABLE "dependencies" ADD CONSTRAINT "dependencies_kind" CHECK ("dependencies"."kind" IN ('depends', 'mentions'));--> statement-breakpoint
ALTER TABLE "scoped_dependencies" ADD CONSTRAINT "scoped_dependencies_kind" CHECK ("scoped_dependencies"."kind" IN ('depends', 'mentions'));
