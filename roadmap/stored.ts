/**
 * What this browser kept for the viewer, read back through a schema: preferences, the layout's memory, hand-resized
 * sizes. Browser storage is outside the code's control (an older build wrote it, a person edited it, another tab or
 * extension cleared half of it), so it is an untrusted boundary like a tool's input, and validated with zod like one
 * (the project's rule, CLAUDE.md's Conventions). A read that is missing, unparseable or the wrong shape returns the
 * fallback rather than throwing: a lost preference is a nuisance, a viewer that won't open is not.
 *
 * `zod/mini`, the functional build, rather than `zod`: the viewer is a static page that downloads every byte it uses,
 * and the mini build is the one that tree-shakes to what is called.
 */
import { z } from "zod/mini";

/** A value kept as JSON under `key`, or `fallback` when it isn't there or doesn't fit `schema`. */
export function readStored<T>(key: string, schema: z.ZodMiniType<T>, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    // Unavailable storage, or text that isn't JSON.
    return fallback;
  }
}

/** A value kept as plain text under `key` (a preference written with `setItem(key, value)`), checked by `schema`. */
export function readStoredText<T>(key: string, schema: z.ZodMiniType<T>, fallback: T): T {
  try {
    const parsed = schema.safeParse(localStorage.getItem(key));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

/** Keep `value` as plain text under `key`, for `readStoredText` to read back. Storage can be unavailable (a private
 *  window, a full quota), and nothing kept here is worth an error: the value then holds only until the page reloads. */
export function writeStoredText(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // unavailable storage: see above
  }
}
