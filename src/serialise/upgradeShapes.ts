/**
 * The 0.x shapes a plan file can hold, converted to the current ones (`DIST-17`): `npx attraverso upgrade`'s alone.
 * The loader reads none of them and refuses a file that still has any (`formatProblem`, whose `OLD_PROJECT_KEYS` and
 * `OLD_ITEM_KEYS` list them), so this is the one place they are converted; the test holds the two lists together.
 *
 * **On the raw file, before the schema sees it**, so the schema describes only the current shape. Each conversion
 * is what the loader used to do on every load through 0.x:
 *
 * - **`notes:` becomes `comments:`** (`CTX-2`), on the project and on each item. Both present means a hand-merged
 *   file, so they are concatenated: ids are kept on import, so a row under both would collide loudly rather than
 *   silently keep one copy.
 * - **`sessions:` and an item's `priority:` are dropped** (`CTX-10`, `PROJ-8`). Nothing read either.
 * - **Context sections become context items** (`CTX-19.2`) in `ABOUT`, by `sectionsAsItems`'s rules, and the
 *   project's `protocol` names the protocol's ref unless it already names one.
 * - **A section's source references follow it to its item** (`CTX-13`), keyed as they were (a pointer key is unique in
 *   its project, so none can collide with an item's), whether they sat inline under `context_references:` or in the
 *   references file under `context:`. They go where the project's other references are: into the file when it has
 *   an entry for the project, since a file entry is what the loader reads for every item of that project, otherwise
 *   inline, which the save then moves out.
 *
 * The rest of the file is passed through untouched, for the schema to judge when the upgrade parses the result.
 */
import { z } from "zod";
import { sectionsAsItems } from "./contextItems";
import { PLAN_FORMAT } from "./plan";

// Only what the conversions read is described; everything else passes through (`looseObject`) for the real schema.
const comments = z.array(z.unknown()).optional();
const oldItemSchema = z.looseObject({ ref: z.string(), area: z.string(), comments, notes: comments });
const oldProjectSchema = z.looseObject({
  key: z.string(),
  updated_at: z.string(),
  protocol: z.string().optional(),
  areas: z.array(z.looseObject({ key: z.string(), sort_order: z.number() })),
  items: z.array(oldItemSchema),
  comments,
  notes: comments,
  context: z.record(z.string(), z.string()).optional(),
  context_references: z.record(z.string(), z.unknown()).optional(),
});
const oldStoreSchema = z.looseObject({ projects: z.array(oldProjectSchema).optional() });
const oldReferencesSchema = z.record(
  z.string(),
  z.looseObject({ items: z.record(z.string(), z.unknown()).optional(), context: z.record(z.string(), z.unknown()).optional() }),
);

type OldProject = z.infer<typeof oldProjectSchema>;
type OldItem = z.infer<typeof oldItemSchema>;
type OldReferences = z.infer<typeof oldReferencesSchema>;

/** `notes:` folded into `comments:`, which is left out when there are none, as the export leaves it. */
function withComments<T extends { comments?: unknown[]; notes?: unknown[] }>({ notes, ...owner }: T): Omit<T, "notes"> {
  const all = [...(owner.comments ?? []), ...(notes ?? [])];
  return { ...owner, ...(all.length > 0 ? { comments: all } : {}) };
}

/** One project in the current shape, with its sections' references by their new refs, for the caller to place. */
function upgradeProject(project: OldProject, filed: Record<string, unknown>): { project: Record<string, unknown>; sectionReferences: Record<string, unknown> } {
  // Read from `project` rather than `rest`: `Omit` over a loose object's index signature loses the declared keys.
  const { context, context_references: inline } = project;
  const { context: _context, context_references: _inline, sessions: _sessions, ...rest } = withComments(project);
  const items = project.items.map(({ priority: _priority, ...item }) => withComments(item));
  // When the plan last changed: the nearest thing to when the sections were written that the file records.
  const sections = sectionsAsItems(context ?? {}, { items: project.items, areas: project.areas, at: project.updated_at });
  const sectionReferences: Record<string, unknown> = {};
  for (const { heading, item } of sections.items) {
    // The references file wins over inline, as it did on load: every save since the file existed went there.
    const sourced = filed[heading] ?? inline?.[heading];
    if (sourced !== undefined) sectionReferences[item.ref] = sourced;
  }
  return {
    project: {
      ...rest,
      ...(sections.area === null ? {} : { areas: [...project.areas, sections.area] }),
      ...(rest.protocol === undefined && sections.protocol !== undefined ? { protocol: sections.protocol } : {}),
      items: [...items, ...sections.items.map(({ item }) => item)],
    },
    sectionReferences,
  };
}

/**
 * A 0.x plan file's parsed YAML, and its references file's (`{}` when it has none), in the current shapes. Throws a
 * `ZodError` when the plan isn't shaped like a plan at all, before anything is converted.
 */
export function upgradeShapes(rawPlan: unknown, rawReferences: unknown): { plan: unknown; references: OldReferences } {
  const store = oldStoreSchema.parse(rawPlan);
  const files = oldReferencesSchema.parse(rawReferences ?? {});
  const references: OldReferences = {};
  const projects = (store.projects ?? []).map((old) => {
    const { context: filed, ...entry }: OldReferences[string] = files[old.key] ?? {};
    const { project, sectionReferences } = upgradeProject(old, filed ?? {});
    if (old.key in files) {
      const items = { ...entry.items, ...sectionReferences };
      references[old.key] = { ...entry, ...(Object.keys(items).length > 0 ? { items } : {}) };
      return project;
    }
    const placed = (project.items as OldItem[]).map((item) => (item.ref in sectionReferences ? { ...item, references: sectionReferences[item.ref] } : item));
    return { ...project, items: placed };
  });
  // A references file can name a project the plan doesn't hold; it is kept as it was, for `apm:check` to report.
  for (const [key, entry] of Object.entries(files)) if (!(key in references)) references[key] = entry;
  // Stamped with the current format, which is what the conversion makes it: the loader refuses a file without one.
  return { plan: { ...store, format: PLAN_FORMAT, ...(store.projects !== undefined ? { projects } : {}) }, references };
}
