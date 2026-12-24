/**
 * A status's icon, drawn rather than typed (Alden, 2026-12-21). The glyphs were font characters, and a browser draws
 * each from whichever font has it: the plain circle came out smaller than the half circle beside it in one browser and
 * the same size in another, and the large circle a tenth bigger than the bullseye and half a pixel higher. No glyph
 * could be picked that lined up everywhere, so each is a shape on one 14-unit box, the progress ring's, in one stroke.
 *
 * The open statuses read as a sequence: an empty circle (to do), half filled (in progress), a bullseye (built, in
 * review), then a tick. Review was the circle filled whole, which read as a large bullet point beside a title rather
 * than a status, so it keeps the outline the others have (Alden, 2026-12-22). Planning is a pencil and context a
 * diamond, apart from the sequence, since neither is a step along it. Sized `1em`, so an icon follows the text it sits
 * in, as the glyphs did.
 */
import type { ReactNode } from "react";
import type { Status } from "../scripts/tickets";

/** The box every shape is drawn on, and the progress ring's (`ItemList.tsx` takes its size from here), so a ring and an
 *  icon are one size wherever they sit together. The shapes' own coordinates are on this box. */
export const ICON_BOX = 14;
export const ICON_CENTRE = ICON_BOX / 2;
const C = ICON_CENTRE;
const R = 5.25;

/** The shapes a progress ring's inner mark draws again, small (`InnerMark` in `ItemList.tsx`), spelled once here so
 *  the mark cannot drift from the icon it stands for. */
export const TICK_PATH = "M2.5 7.4 L5.7 10.5 L11.5 3.8";
export const PENCIL_PATH = "M2.2 11.8 L2.9 9 L9.6 2.3 L11.7 4.4 L5 11.1 Z";
/** The left half of a disc of radius `r` on the box's centre: the arc from the top round the left side to the bottom. */
export const halfDiscPath = (r: number) => `M${C} ${C - r} A${r} ${r} 0 0 0 ${C} ${C + r} Z`;

const SHAPES = {
  "to-do": <circle cx={C} cy={C} r={R} />,
  "in-progress": (
    <>
      <circle cx={C} cy={C} r={R} />
      {/* The left half, filled. Unstroked, or its straight edge takes the outline's stroke too, half of it past the
          centre, and the split reads off to the right. */}
      <path d={halfDiscPath(R)} fill="currentColor" stroke="none" />
    </>
  ),
  review: (
    <>
      <circle cx={C} cy={C} r={R} />
      <circle cx={C} cy={C} r={2.75} fill="currentColor" />
    </>
  ),
  done: <path d={TICK_PATH} strokeWidth="2" />,
  planning: (
    <>
      {/* A pencil from bottom left to top right: its body, its point, and the band at the end. */}
      <path d={PENCIL_PATH} />
      <path d="M8.1 3.8 L10.2 5.9" />
    </>
  ),
  context: <path d="M7 1.6 L12.4 7 L7 12.4 L1.6 7 Z" />,
} satisfies Record<Status, ReactNode>;

export function StatusIcon({ status }: { status: Status }) {
  return (
    <svg
      className="status-icon"
      viewBox={`0 0 ${ICON_BOX} ${ICON_BOX}`}
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {SHAPES[status]}
    </svg>
  );
}
