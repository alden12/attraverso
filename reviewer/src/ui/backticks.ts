import { escapeHtml, highlightLine } from "./highlight";

/** A piece of the review's prose: words, or code the agent that wrote it put in backticks. */
export type ProsePart = { kind: "text" | "code"; text: string };

/**
 * The review's prose cut at its backticks (FLOW-46). Only what an agent marked is code: the app never picks out words
 * that look like names, since "states" is an English word too and guessing names from free text is what CHECK-15 took
 * out. A backtick with no partner is kept as written, and so is an empty pair, rather than eating the text after it.
 */
export function proseParts(text: string): ProsePart[] {
  const pieces = text.split("`");
  // An even count of pieces means an odd count of backticks: the last one has no partner.
  const unmatched = pieces.length % 2 === 0 ? (pieces.pop() ?? "") : null;
  const parts = pieces.map((piece, index): ProsePart => {
    if (index % 2 === 0) return { kind: "text", text: piece };
    return piece === "" ? { kind: "text", text: "``" } : { kind: "code", text: piece };
  });
  const all = unmatched === null ? parts : [...parts, { kind: "text" as const, text: `\`${unmatched}` }];
  // Neighbouring words joined, and empty ones dropped, so the parts are what a reader sees.
  return all.reduce<ProsePart[]>((joined, part) => {
    const last = joined.at(-1);
    if (part.kind === "text" && part.text === "") return joined;
    if (part.kind === "text" && last?.kind === "text")
      return [...joined.slice(0, -1), { ...last, text: last.text + part.text }];
    return [...joined, part];
  }, []);
}

/**
 * Prose as HTML: its words escaped, its code highlighted in the file's language (plain where there is none) with the
 * review's followable names wrapped as they are on the code's lines, so a name in a heading opens the same popover.
 */
export const proseHtml = (text: string, language: string | null, names?: RegExp): string =>
  proseParts(text)
    .map((part) =>
      part.kind === "text"
        ? escapeHtml(part.text)
        : `<code class="prose-code">${highlightLine(part.text, language, names)}</code>`,
    )
    .join("");
