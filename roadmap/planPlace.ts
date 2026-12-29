/**
 * The Plan tab's place, handed over a project switch (`DIST-28.1`). Opening another plan's item or area switches
 * project, which remounts the viewer with nothing of the last one's state (`mount.tsx`), but the tree is of every
 * project and should not move under the click: it comes back scrolled where it was, focus on the row that had it, and
 * the same statuses hidden. The project switcher leaves it too, asking for the project picked to be pointed out, since
 * the tree has it already and would otherwise look as if nothing had happened.
 *
 * A key of its own rather than a kind of `App`'s hand-over, since it travels beside one: an area opened from the tree
 * leaves both. This tab's only, and read once, so a reload or a later switch finds nothing.
 */
import { z } from "zod/mini";
import { STATUS_VALUES, type Status } from "../scripts/tickets";

const KEY = "attraverso.plan.place";

/** Where the tree was: how far down, and the row that had focus, itself or something in it, if one did. */
const TreePlaceSchema = z.object({ scroll: z.number(), focus: z.nullable(z.string()) });
export type TreePlace = z.infer<typeof TreePlaceSchema>;

const PlaceSchema = z.object({ at: z.string(), tree: TreePlaceSchema, hidden: z.array(z.enum(STATUS_VALUES)), flash: z.boolean() });
type Place = z.infer<typeof PlaceSchema>;

/** Leave the place for the mount of the project `at`, whose row it lights up for a moment if `flash`. Without storage the
 *  switch just starts the tree afresh. */
export function leavePlace(at: string, tree: TreePlace, hidden: ReadonlySet<Status>, { flash = false } = {}): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ at, tree, hidden: [...hidden], flash } satisfies Place));
  } catch {
    // unavailable storage: see above
  }
}

/** The place left for this project's mount, if any. Read without clearing it, since React may call an initialiser
 *  twice; the mount clears it in an effect, with `clearPlace`. */
export function readPlace(project: string | undefined): Place | null {
  try {
    const parsed = PlaceSchema.safeParse(JSON.parse(sessionStorage.getItem(KEY) ?? "null"));
    return parsed.success && parsed.data.at === project ? parsed.data : null;
  } catch {
    return null;
  }
}

export function clearPlace(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // unavailable storage: nothing was left
  }
}
