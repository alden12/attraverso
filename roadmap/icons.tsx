/** Icons drawn inline in `currentColor`, so they follow the theme and need no asset or icon library. */
import type { ReactNode } from "react";

export const icon = (paths: ReactNode) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths}
  </svg>
);
export const GraphIcon = () => icon(<><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="8" r="2.5" /><circle cx="9" cy="18" r="2.5" /><path d="M8.3 7.2l7.4 0.6M7 8.4l1.6 7.2" /></>);
export const HomeIcon = () => icon(<path d="M4 11l8-7 8 7v9h-5.5v-6h-5v6H4z" />);
/** Points right at something folded; turned to point down when it is open. */
export const FoldIcon = () => icon(<path d="M9 5l7 7-7 7" />);
// Three dots stacked: the usual "more" menu.
export const MoreIcon = () => icon(<><circle cx="12" cy="5" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="12" cy="19" r="1.4" /></>);
