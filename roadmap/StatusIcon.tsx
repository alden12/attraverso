/**
 * A status's icon, drawn rather than typed (Alden, 2026-12-21). The glyphs were font characters, and a browser draws
 * each from whichever font has it: the plain circle came out smaller than the half circle beside it in one browser and
 * the same size in another, and the large circle a tenth bigger than the bullseye and half a pixel higher. No glyph
 * could be picked that lined up everywhere, so each is a shape on one 14-unit box, the progress ring's, in one stroke.
 *
 * The open statuses read as a sequence: an empty circle (to do), half filled (in progress), a ring with its centre
 * filled (built, in review), then a tick. Planning is a pencil and context a diamond, apart from the sequence, since
 * neither is a step along it. Sized `1em`, so an icon follows the text it sits in, as the glyphs did.
 *
 * `STATUSES[status].icon` stays as the text form, for what can only hold text (a native dropdown's options).
 */
import type { ReactNode } from "react";
import type { Status } from "../scripts/tickets";

const R = 5.25;

const SHAPES = {
  "to-do": <circle cx="7" cy="7" r={R} />,
  "in-progress": (
    <>
      <circle cx="7" cy="7" r={R} />
      {/* The left half, filled: the arc from the top round the left side to the bottom. Unstroked, or its straight
          edge takes the outline's stroke too, half of it past the centre, and the split reads off to the right. */}
      <path d={`M7 ${7 - R} A${R} ${R} 0 0 0 7 ${7 + R} Z`} fill="currentColor" stroke="none" />
    </>
  ),
  review: (
    <>
      <circle cx="7" cy="7" r={R} />
      <circle cx="7" cy="7" r="2.4" fill="currentColor" stroke="none" />
    </>
  ),
  done: <path d="M2.5 7.4 L5.7 10.5 L11.5 3.8" strokeWidth="2" />,
  planning: (
    <>
      {/* A pencil from bottom left to top right: its body, its point, and the band at the end. */}
      <path d="M2.2 11.8 L2.9 9 L9.6 2.3 L11.7 4.4 L5 11.1 Z" />
      <path d="M8.1 3.8 L10.2 5.9" />
    </>
  ),
  context: <path d="M7 1.6 L12.4 7 L7 12.4 L1.6 7 Z" />,
} satisfies Record<Status, ReactNode>;

export function StatusIcon({ status, className }: { status: Status; className?: string }) {
  return (
    <svg
      className={className === undefined ? "status-icon" : `status-icon ${className}`}
      viewBox="0 0 14 14"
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
