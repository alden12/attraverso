/**
 * A built-in page's stylesheet scoped to the element it is drawn in (VIEW-74.2): the reviewer's, which the local
 * viewer builds in (`main.tsx`).
 *
 * Both stylesheets are written for a page of their own: each sets `:root` tokens of the same names (`--bg`, `--line`,
 * `--muted`) to different colours, styles `body`, and a few class names are in both. On one page they would restyle
 * each other. So the build rewrites every rule of the page's sheet to sit under `scope`, the class of the element the
 * page is drawn in:
 *
 * - **`:root` and `body` become that element**: its tokens, its theme attribute, its font and background.
 * - **`html` becomes the document's root while the page is in it** (`html:has(.scope)`): what has to be on the element
 *   that scrolls, the scroll padding a jump lands below.
 * - **Everything else is a descendant of the scope.**
 *
 * The page keeps its own state (a toolbar hidden on scroll) on an element inside the scope rather than on the document's
 * root, which is the viewer's, so a rule about it is an ordinary descendant.
 *
 * The page's own build is untouched. A PostCSS plugin, typed structurally so it needs no PostCSS types: vite runs it.
 */

/** The parts of a PostCSS rule and stylesheet this reads and writes. */
interface CssRule {
  selector: string;
  parent?: { type: string; name?: string } | undefined;
}
interface CssRoot {
  source?: { input?: { file?: string } };
  walkRules: (visit: (rule: CssRule) => void) => void;
}

/** How far each bracket takes a selector into a nested part, where a comma doesn't end it. */
const DEPTH: Record<string, number> = { "(": 1, ")": -1, "[": 1, "]": -1 };

/** `list` split at its top-level commas, so `:not(a, b)` stays one piece. */
const splitSelectors = (list: string): string[] =>
  [...list].reduce<{ parts: string[]; depth: number }>(
    ({ parts, depth }, character) => {
      const nextDepth = depth + (DEPTH[character] ?? 0);
      if (character === "," && depth === 0) return { parts: [...parts, ""], depth };
      return { parts: [...parts.slice(0, -1), parts.at(-1)! + character], depth: nextDepth };
    },
    { parts: [""], depth: 0 },
  ).parts;

/** Where a selector's first part ends: at a combinator, or the end. */
const BOUNDARY = "(?=$|[\\s.:[>+~])";
const ELEMENT_ROOT = new RegExp(`^(?::root|body)${BOUNDARY}`);
const HTML = new RegExp(`^html${BOUNDARY}`);

export interface ScopeOptions {
  /** The class of the element the page is drawn in, without its dot. */
  scope: string;
}

/** One selector under the scope (see the module's comment for the three cases). */
export function scopeSelector(selector: string, { scope }: ScopeOptions): string {
  const trimmed = selector.trim();
  const within = `.${scope}`;
  if (ELEMENT_ROOT.test(trimmed)) return trimmed.replace(ELEMENT_ROOT, within);
  if (HTML.test(trimmed)) return trimmed.replace(HTML, `html:has(${within})`);
  return `${within} ${trimmed}`;
}

/** A rule's whole selector list under the scope. */
export const scopeSelectorList = (list: string, options: ScopeOptions): string =>
  splitSelectors(list)
    .map((selector) => scopeSelector(selector, options))
    .join(", ");

/**
 * The PostCSS plugin: every rule of each stylesheet `applies` accepts (by its file's path) under the scope, except a
 * keyframe's steps (`from`, `50%`), which aren't selectors. Every other stylesheet is left as it is.
 */
export const scopeStyles = (options: ScopeOptions & { applies: (file: string) => boolean }) => ({
  postcssPlugin: "scope-styles",
  Once(root: CssRoot) {
    const file = root.source?.input?.file;
    if (file === undefined || !options.applies(file)) return;
    root.walkRules((rule) => {
      if (rule.parent?.type === "atrule" && /keyframes$/i.test(rule.parent.name ?? "")) return;
      rule.selector = scopeSelectorList(rule.selector, options);
    });
  },
});
