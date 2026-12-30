/**
 * The Next pane (`VIEW-75.1`, `PROJ-16`): the Next list, each entry a tile, a push's open work listed
 * under it. Drawn from `nextBoard`, the layout `get_project` uses, so the pane and the text a session reads put every
 * item in the same place and number Next the same way; this file only draws it.
 *
 * - **A tile is a jump, as the rows were**: clicking it, or a member, selects that item, which the graph and the detail
 *   pane already follow. A member of another project is shown with its key, and clicking it opens that project with
 *   the item selected, as a card in a nested plan's box on the graph does (Alden, 2026-12-14: it had done nothing, to
 *   keep the place, and read as broken).
 * - **A tile with members folds**, from its own button so that clicking the tile still selects it. What is folded is
 *   kept in this browser per project, since a push folded away is folded away until it is wanted again.
 * - **A long lane lists its first few and opens out in place** (`MEMBERS_SHOWN`, the pack's cut): "And N more" lists
 *   the rest under them and "Show fewer" puts them back. It selected the tile's item before, which left the rest
 *   reachable only through that item's links. Not kept: a long lane read once is not a setting.
 * - **Filtered out of the graph is dimmed, never dropped**, as before: the agreed order is the agreed order.
 * - **A member opens its sub-items in place**, as a row in the item pane does (`ExpandableRow`, VIEW-85), and draws
 *   its members' progress ring in place of its icon once some are under way or done (`ringStandsIn`); the tile's bar
 *   draws the same parts in the same colours (`progressParts`), so the two read alike.
 */
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import {
  describeGroupWith,
  groupPlaces,
  doneWords,
  MEMBERS_SHOWN,
  type BoardMember,
  type BoardTile,
  type NextBoard,
} from "../scripts/nextBoard";
import { STATUSES } from "../scripts/tickets";
import { FoldIcon } from "./icons";
import { DoneToggle, ExpandableRow, progressParts, progressTitle, type Rows } from "./ItemList";
import { OpenItem } from "./ItemRow";
import { readStored, readStoredText, writeStoredText } from "./stored";
import { StatusIcon } from "./StatusIcon";

const foldedKey = (project: string) => `attraverso.next.folded.${project}`;

const scrollKey = (project: string) => `attraverso.next.scroll.${project}`;

/** How long scrolling must have stopped before its position is saved, so a fling is one write rather than one a frame
 *  (the kept-scroll e2e polls storage rather than sleeping against it). */
const SAVE_AFTER_MS = 150;

/** What only the reader does: any of these on the list means they are scrolling it themselves. */
const READER_INPUT = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Where the list was scrolled to, kept in this browser per project and put back when the pane opens again: opening an
 * item replaces the pane, so going back, switching view or reloading started the list at the top again, a long way
 * from the tile just looked at (Alden, 2026-12-23). Saved once scrolling settles rather than on every frame.
 */
function useKeptScroll(project: string) {
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Before paint, so the list never shows at the top first and then jumps. When the first try falls short, because on
  // a fresh load the pane can be shorter than its list for a moment (styles still arriving) and a position past the
  // end is clamped to it, it is tried again each time the pane or its contents change size, until it lands. Watched
  // rather than polled, and given up the moment the reader scrolls for themselves, so it never pulls them back.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const top = readStoredText(scrollKey(project), z.coerce.number(), 0);
    const landed = () => {
      element.scrollTop = top;
      return Math.abs(element.scrollTop - top) <= 1;
    };
    const cancelTimer = () => clearTimeout(timer.current);
    if (landed()) return cancelTimer;
    const stop = () => {
      watcher.disconnect();
      for (const type of READER_INPUT) element.removeEventListener(type, stop);
    };
    const watcher = new ResizeObserver(() => {
      if (landed()) stop();
    });
    // The pane for its own height, and what it holds for the list's.
    watcher.observe(element);
    for (const child of element.children) watcher.observe(child);
    for (const type of READER_INPUT) element.addEventListener(type, stop, { passive: true });
    return () => {
      stop();
      cancelTimer();
    };
  }, [project]);
  const onScroll = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (ref.current !== null) writeStoredText(scrollKey(project), String(Math.round(ref.current.scrollTop)));
    }, SAVE_AFTER_MS);
  };
  return { ref, onScroll };
}

/** A set of refs toggled one at a time, held for as long as the pane is open. */
function useToggledRefs(): [ReadonlySet<string>, (ref: string) => void] {
  const [refs, setRefs] = useState<ReadonlySet<string>>(new Set());
  const toggle = (ref: string) =>
    setRefs((current) => {
      const next = new Set(current);
      if (!next.delete(ref)) next.add(ref);
      return next;
    });
  return [refs, toggle];
}

/** Which tiles are open, kept in this browser under `key` as the ones turned from how they start, so a tile new to the
 *  list starts as the rest do. The pane is keyed by project, so another project's pane reads its own. */
function useOpenTiles(key: string, startFolded: boolean): { isOpen: (ref: string) => boolean; toggle: (ref: string) => void } {
  const [turned, setTurned] = useState(() => new Set(readStored(foldedKey(key), z.array(z.string()), [])));
  const isOpen = (ref: string) => turned.has(ref) === startFolded;
  const toggle = (ref: string) => {
    const refs = new Set(turned);
    if (!refs.delete(ref)) refs.add(ref);
    setTurned(refs);
    try {
      localStorage.setItem(foldedKey(key), JSON.stringify([...refs]));
    } catch {
      // unavailable storage: the fold still holds until the pane is drawn afresh
    }
  };
  return { isOpen, toggle };
}

interface ListProps {
  board: NextBoard;
  project: string;
  /** What a lane's rows need, as the item pane's lists have it: another project's member opens that project with the
   *  item selected. */
  rows: Rows;
  /** Select an item of this project, from a tile. */
  onPick: (ref: string) => void;
  /** Tiles start folded, and are kept apart from the pane's: Home is a short preview. */
  startFolded?: boolean;
}

/** The list itself, for the pane below and for the side bar's Home, which has a heading of its own. */
export function NextList({ board, project, rows, onPick, startFolded = false }: ListProps) {
  const { colourOf, hidden } = rows;
  const openItem = useContext(OpenItem);
  const { isOpen, toggle } = useOpenTiles(startFolded ? `${project}.home` : project, startFolded);
  // The tiles whose whole lane is listed, past the first `MEMBERS_SHOWN`, and those whose done members are listed.
  // Neither is kept: a list opened to look is not a setting, unlike a fold.
  const [listedWhole, toggleWhole] = useToggledRefs();
  const [doneListed, toggleDone] = useToggledRefs();
  const kept = useKeptScroll(project);

  const member = (m: BoardMember) => (
    <li key={m.ref}>
      <ExpandableRow
        className="next-tile__member"
        itemRef={m.ref}
        item={rows.resolve(m.ref)}
        rows={rows}
        extra={
          // An entry on Next drawn here rather than as its own tile keeps its number, said where the item is.
          m.position !== null && (
            <span className="next-tile__place" title={`Number ${m.position} on Next`}>
              #{m.position}
            </span>
          )
        }
      />
    </li>
  );

  const tile = (t: BoardTile) => {
    const hasLane = t.members.length > 0 || t.elsewhere.length > 0;
    const open = hasLane && isOpen(t.ref);
    const status = STATUSES[t.item.status];
    const rest = t.members.length - MEMBERS_SHOWN;
    const whole = rest > 0 && listedWhole.has(t.ref);
    // Its done members, which no lane lists, on every tile that has any (Alden, 2026-12-23): under the head of one
    // with no lane, and at the end of a lane, so shown only once the lane is open and its last rows are listed. What
    // is finished comes after everything left, never between it and "And 3 more".
    const doneCaption = !hasLane || (open && (rest <= 0 || whole)) ? doneWords(t.done.length) : null;
    const doneOpen = doneCaption !== null && doneListed.has(t.ref);
    // Under the head, or as the lane's last row, reading as one of its rows: either way it lists them below it, in
    // place, so a done sub-item is a click away without taking a row each until asked for (Alden, 2026-12-23).
    const doneButton =
      doneCaption === null ? null : (
        <DoneToggle caption={doneCaption} open={doneOpen} onToggle={() => toggleDone(t.ref)} head={!hasLane} />
      );
    return (
      <li key={t.ref} className="next-tile" data-hidden={hidden.has(t.ref)}>
        <div className="next-tile__head" data-row>
          <button className="next-tile__main" aria-current={t.ref === openItem || undefined} onClick={() => onPick(t.ref)} title={t.item.title}>
            <span className="next__pos">{t.position}</span>
            {/* Named rather than hovered, as `ItemRow`'s is, so the button's title shows over the whole head. Always
                the item's own status: the tile's bar already says how far along its members are, so the icon is never
                left out or replaced by a ring, as a row's is (Alden, 2026-12-23, for one rule on every tile). */}
            <span className="next-tile__status" style={{ color: status.colour }} aria-label={status.label}>
              <StatusIcon status={t.item.status} />
            </span>
            <span className="next__id" style={{ color: colourOf(t.ref) }}>
              {t.ref}
            </span>
            <span className="next-tile__title">{t.item.title}</span>
            {t.progress !== null && (
              <span className="next-tile__progress" title={progressTitle(t.progress)}>
                <span className="next-tile__bar">
                  {progressParts(t.progress).map(({ count, colour }) => (
                    <i key={colour} style={{ width: `${(100 * count) / t.progress!.total}%`, background: colour }} />
                  ))}
                </span>
                {t.progress.done} of {t.progress.total} done
              </span>
            )}
          </button>
          {hasLane && (
            <button
              className="next-tile__fold"
              aria-expanded={open}
              aria-label={open ? `Fold ${t.ref}` : `Unfold ${t.ref}`}
              title={open ? "Fold" : t.members.length > 0 ? `${t.members.length} open` : "Unfold"}
              onClick={() => toggle(t.ref)}
            >
              {/* A lane can hold only drawn-above notes, every open member ranking higher, and "0" reads as empty */}
              {!open && t.members.length > 0 && t.members.length}
              <FoldIcon />
            </button>
          )}
        </div>
        {open && (
          <ul className="next-tile__lane">
            {(whole ? t.members : t.members.slice(0, MEMBERS_SHOWN)).map(member)}
            {rest > 0 && (
              <li>
                <button className="next-tile__more" aria-expanded={whole} onClick={() => toggleWhole(t.ref)}>
                  {whole ? "Show fewer" : `And ${rest} more`}
                </button>
              </li>
            )}
            {t.elsewhere.length > 0 && (
              <li className="next-tile__note">
                {/* A line for each tile they sit in. Each ref opens its item, as a row does: the note says where to
                    look, and a click goes there. */}
                {groupPlaces(t.elsewhere).map((group) => (
                  <div key={group.refs[0]}>
                    {describeGroupWith(group, (ref) => (
                      <button key={ref} className="next-tile__note-ref" onClick={() => onPick(ref)}>
                        {ref}
                      </button>
                    ))}
                  </div>
                ))}
              </li>
            )}
            {doneButton !== null && <li>{doneButton}</li>}
            {/* A level deeper than the row that lists them, framed as a row's members are. */}
            {doneOpen && (
              <li>
                <div className="item-list__members">
                  <ul className="item-list item-list--nested" aria-label={`${t.ref}'s done items`}>
                    {t.done.map(member)}
                  </ul>
                </div>
              </li>
            )}
          </ul>
        )}
        {!hasLane && doneButton}
        {!hasLane && doneOpen && (
          <ul className="next-tile__lane" aria-label={`${t.ref}'s done items`}>
            {t.done.map(member)}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="next-board" ref={kept.ref} onScroll={kept.onScroll}>
      {/* The pane's own heading names it, so the list has none (a "Next" under "Next" read as a stutter). */}
      {board.next.length === 0 ? (
        // Opened on an empty list rather than disabled, so the pane says how to fill it: the order is the agent's to
        // write, with set_next, and there is no control for it here.
        <p className="next-board__empty">Nothing on Next yet. Ask the agent to add items to the Next list.</p>
      ) : (
        <ul className="next-board__tiles" aria-label="Next entries">
          {board.next.map((t) => tile(t))}
        </ul>
      )}
    </div>
  );
}

export function NextPane({
  projectName,
  onClose,
  ...list
}: ListProps & {
  /** Named beside the pane's heading, so which project's order this is never has to be inferred. */
  projectName: string;
  onClose: () => void;
}) {
  return (
    <aside className="detail" aria-label="Next">
      <div className="detail__head" data-sheet-hold>
        <span className="next__head">
          <span className="detail__id">Next</span>
          <span className="next__project">{projectName}</span>
        </span>
        <button className="detail__close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <NextList {...list} />
    </aside>
  );
}
