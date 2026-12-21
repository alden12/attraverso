import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useReview } from "./context";
import { frameOf, homeHref } from "./pane";
import { shownCounts } from "./state";
import { SinceBadge } from "./SinceReview";

/**
 * What is left to read: the changed lines on screen in files not yet viewed (marking a file viewed folds it away),
 * against the PR's totals. It falls as the reader works through, and rises when they open a fold.
 */
function LeftToRead() {
  const { review, state } = useReview();
  const { pr } = review.annotations;
  const shown = shownCounts(review, state);
  const of = (count: number, total: number) => (count < total ? <span className="of"> (of {total})</span> : null);
  return (
    <span title="Changed lines still to read on screen, of the PR's total">
      to read <span className="plus">+{shown.added}</span>
      {of(shown.added, pr.added)} <span className="minus">−{shown.removed}</span>
      {of(shown.removed, pr.removed)}
    </span>
  );
}

/**
 * The back link's arrow, drawn rather than the `←` character, whose place in its line box varies by font and sat
 * off centre beside the label.
 */
function BackArrow() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor">
      <path d="M13 8H3M7 4 3 8l4 4" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The menu button's three lines. */
function MenuIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor">
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** How far the page must move down before the bar hides, so a jitter doesn't flicker it. */
const SCROLL_SLACK = 12;
/**
 * How far the page must move up before the bar comes back: a few lines, so scrolling up to see the line above doesn't
 * bring it over the code (Alden, on a phone, 2026-11-29). A flick brings it back at once (`FLICK`).
 */
const SHOW_AFTER = 100;
/** An upward scroll this fast, in pixels a millisecond, is the reader heading somewhere, so the bar comes back. */
const FLICK = 1.2;

/**
 * On a small screen the bar hides while the reader scrolls down and comes back when they scroll up far or fast, so it
 * costs no reading space (Alden, reading on a phone). An attribute on the app's frame (`data-bar-hidden`), which only the small-screen styles act on.
 *
 * Only once the page has scrolled a bar's height past where the bar sticks, so it doesn't vanish the moment it
 * sticks. The bar heads the page, so that is a bar's height of scrolling; were something placed above it, the
 * distance is measured from that element's bottom instead, so the bar would not slide while still in its place.
 */
function useHideOnScroll(bar: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const frame = frameOf(bar.current);
    const hide = (hidden: boolean) => frame?.toggleAttribute("data-bar-hidden", hidden);
    let last = window.scrollY;
    let lastAt = performance.now();
    // Where the scroll last turned around, so the distance counts from there: a long slow scroll up adds up.
    let turn = last;
    let goingDown = true;
    const onScroll = () => {
      const now = window.scrollY;
      const at = performance.now();
      if (now === last) return;
      const down = now > last;
      if (down !== goingDown) [turn, goingDown] = [last, down];
      const speed = (last - now) / Math.max(at - lastAt, 1);
      [last, lastAt] = [now, at];
      const height = bar.current?.getBoundingClientRect().height ?? 0;
      // Nothing above it when it heads the page, where it is stuck from the start, once scrolled a bar's height.
      const above = bar.current?.previousElementSibling?.getBoundingClientRect().bottom ?? -window.scrollY;
      if (!(above < -height)) return hide(false);
      if (down && now - turn >= SCROLL_SLACK) hide(true);
      if (!down && (turn - now >= SHOW_AFTER || speed >= FLICK)) hide(false);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      hide(false);
    };
  }, [bar]);
}

/**
 * How the code is shown: the whys under headings, translations, the code's own comments, and every fold opened. The
 * defaults suit a first read, so these sit tucked away in the PR's header rather than always on screen.
 */
export function ViewSwitches() {
  const { review, state, dispatch } = useReview();
  const into = review.annotations.translation?.into;
  return (
    <div className="view-switches">
      <button aria-pressed={state.showWhy} onClick={() => dispatch({ type: "flip", flag: "showWhy" })}>
        Whys
      </button>
      {into && (
        <button
          aria-pressed={state.translate}
          onClick={() => dispatch({ type: "flip", flag: "translate" })}
          title={`The key lines, translated into ${into}`}
        >
          Translations
        </button>
      )}
      <button
        aria-pressed={state.showComments}
        onClick={() => dispatch({ type: "flip", flag: "showComments" })}
        title="The code's own comments; the headings say what is worth knowing from them"
      >
        Comments
      </button>
      <button aria-pressed={state.showAll} onClick={() => dispatch({ type: "flip", flag: "showAll" })}>
        Show all code
      </button>
    </div>
  );
}

/**
 * The bar pinned to the top as the reader scrolls: the way back, the review's note, the commits-since badge and
 * progress. How the code is shown is `ViewSwitches`, in the PR's header.
 */
export function Toolbar({
  home,
  treeOpen,
  onTree,
}: {
  home?: string;
  /** Whether the file tree is open over the page, on a screen too narrow to show it beside the code. */
  treeOpen: boolean;
  onTree: () => void;
}) {
  const { review, state } = useReview();
  const folded = Object.values(review.annotations.blocks)
    .flat()
    .filter((block) => block.fold).length;
  const viewed = review.order.filter(({ path }) => state.viewed.has(path)).length;
  const bar = useRef<HTMLDivElement>(null);
  // The bar wraps on a narrow screen, so its height is measured, not guessed: jumps and the file tree sit below it.
  // On the document's root rather than the app's frame, the one thing the app still sets there: the window is what
  // scrolls, and its scroll padding (`html` in styles.css) is what reads it. Off the root once the frame scrolls itself.
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const measure = () =>
      document.documentElement.style.setProperty("--toolbar-h", `${element.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useHideOnScroll(bar);
  return (
    <div className="toolbar" ref={bar}>
      {home && (
        // The page with no review named: the open PRs in the dev server, the list of reviews in a build of several.
        <a className="back" href={homeHref()}>
          <BackArrow />
          {home}
        </a>
      )}
      {/* The note goes with the badge and progress, so where the bar wraps they wrap together. */}
      <span className="controls">
        <span className="toolbar-note">
          {folded > 0 && `${folded} low-value block${folded === 1 ? "" : "s"} folded`}
        </span>
        <SinceBadge />
        <span className="progress">
          {viewed} / {review.order.length} viewed · <LeftToRead />
        </span>
      </span>
      {/* Only on a screen too narrow for the tree beside the code (styles.css), where it is the way to the tree: at
          the bar's right end, the back link keeping the left. */}
      <button className="tree-button" aria-label="Files and steps" aria-expanded={treeOpen} onClick={onTree}>
        <MenuIcon />
      </button>
    </div>
  );
}
