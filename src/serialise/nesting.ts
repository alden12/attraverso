/**
 * Which project's plan sits inside which (`VIEW-63.2`), so the viewer can draw a nested plan as a box on its parent's
 * graph. Worked out from the plan files' folders, the same notion of "below" discovery uses (`IMP-21`): a project is
 * nested in the project whose plan file is in the nearest folder above its own. Two projects in one file, or in one
 * folder, are siblings rather than nested, since neither is below the other.
 *
 * Computed by the hosts, which know the files, and sent with the feed as `nesting`; the viewer never sees a path it
 * could compare, only `displayPath`'s, which are relative to each file's own repo and so say nothing about nesting.
 */
import { dirname, sep } from "node:path";

/**
 * Each nested project's parent, by key: `{ child: parent }`. `plans` is every loaded project with its plan file's
 * absolute path, in load order; where a parent file holds several projects, the first of them is the parent, which
 * for a repo's plan is its main project.
 */
export function nestingOf(plans: readonly (readonly [key: string, path: string])[]): Record<string, string> {
  const folders = plans.map(([key, path]) => [key, dirname(path)] as const);
  const nesting: Record<string, string> = {};
  for (const [key, folder] of folders) {
    let best: { key: string; folder: string } | undefined;
    for (const [other, otherFolder] of folders) {
      if (otherFolder === folder || !folder.startsWith(otherFolder.endsWith(sep) ? otherFolder : `${otherFolder}${sep}`)) continue;
      if (best === undefined || otherFolder.length > best.folder.length) best = { key: other, folder: otherFolder };
    }
    if (best !== undefined) nesting[key] = best.key;
  }
  return nesting;
}
