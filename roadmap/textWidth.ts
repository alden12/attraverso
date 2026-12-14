/**
 * How wide a line of text is, in ems of its own font size, so one answer holds at any size it is drawn at.
 *
 * Two ways, for two kinds of caller:
 *
 * - `estimateEms` is a pure guess from approximate glyph widths, for code that has to give the same answer everywhere
 *   and runs in Node: graph.ts sizes cards by it, and those sizes feed the committed layout, which an exact measure
 *   would churn from one platform's system font to the next.
 * - `measureEms` asks the browser, through a canvas's `measureText`, which needs no element and no layout. Exact, for
 *   what is drawn but never stored, and falling back to the estimate where there is no canvas (Node, the tests).
 */

/** A character's approximate width in ems, in the viewer's system sans-serif, leaning wide where platforms differ. */
const glyph = (char: string): number =>
  " ".includes(char) ? 0.28
  : "iljI.,:;'!|`".includes(char) ? 0.3
  : "frt()[]{}-/\\\"".includes(char) ? 0.4
  : "mwMW@%".includes(char) ? 0.9
  : char >= "A" && char <= "Z" ? 0.72
  : char >= "0" && char <= "9" ? 0.6
  : 0.57;

export const estimateEms = (text: string): number => [...text].reduce((sum, char) => sum + glyph(char), 0);

/** The custom property on `:root` holding the viewer's font stack: the stylesheet's `font` reads it, and so does the
 *  measure, so text is measured in the font it is drawn in. */
export const FONT_STACK = "--font-sans";

/** The size to measure at, in px; any would do, ems being the width over it. */
const MEASURE_AT = 100;

// One canvas for every measure, made on first use; null where there is none to make.
let context: CanvasRenderingContext2D | null | undefined;

export function measureEms(text: string, { weight = 400 }: { weight?: number } = {}): number {
  context ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (context === null) return estimateEms(text);
  const stack = getComputedStyle(document.documentElement).getPropertyValue(FONT_STACK).trim() || "sans-serif";
  context.font = `${weight} ${MEASURE_AT}px ${stack}`;
  return context.measureText(text).width / MEASURE_AT;
}
