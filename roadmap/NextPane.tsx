/**
 * The Next pane (`VIEW-75.1`, `PROJ-16`): the Next list, each entry a tile, a push's open work listed
 * under it. Drawn from `nextBoard`, the layout `get_project` uses, so the pane and the text a session reads put every
 * item in the same place and number Next the same way; this file only draws it.
 *
 * - **A tile is a jump, as the rows were**: clicking it, or a member, selects that item, which the graph and the detail
 *   pane already follow. A member of another project is shown with its key, and clicking it opens that project with
 *   the item selected, as a card in a nested plan's box on the graph does (Alden, 2026-12-14: it had done nothing, to
 *   keep the place, and read as broken). One whose plan is not loaded has nothing to open, so does nothing.
 * - **A tile with members folds**, from its own button so that clicking the tile still selects it. What is folded is
 *   kept in this browser per project, since a push folded away is folded away until it is wanted again.
 * - **A long lane lists its first few and opens out in place** (`MEMBERS_SHOWN`, the pack's cut): "And N more" lists
 *   the rest under them and "Show fewer" puts them back. It selected the tile's item before, which left the rest
 *   reachable only through that item's links. Not kept: a long lane read once is not a setting.
 * - **Filtered out of the graph is dimmed, never dropped**, as before: the agreed order is the agreed order.
 * - **A member opens its sub-items in place**, as a row in the item pane does (`ExpandableRow`, VIEW-85), and a to-do
 *   member draws their progress ring in place of its icon; the tile's bar counts done and in review in the same two
 *   colours, so the two read alike.
 */
import { useState } from "react";
import { z } from "zod/mini";
import { describePlaceWith, MEMBERS_SHOWN, type BoardMember, type BoardTile, type NextBoard } from "../scripts/nextBoard";
import { STATUSES } from "../scripts/tickets";
import { ExpandableRow, progressTitle, ringStandsIn, StatusSlot, type Rows } from "./ItemList";
import { readStored } from "./stored";
import { StatusIcon } from "./StatusIcon";

const foldedKey = (project: string) => `attraverso.next.folded.${project}`;

/** The tiles folded in this project, kept in this browser. The pane is keyed by project, so another project's
 *  pane reads its own. */
function useFolded(project: string): [Set<string>, (ref: string) => void] {
  const [folded, setFolded] = useState(() => new Set(readStored(foldedKey(project), z.array(z.string()), [])));
  const toggle = (ref: string) => {
    const refs = new Set(folded);
    if (!refs.delete(ref)) refs.add(ref);
    setFolded(refs);
    try {
      localStorage.setItem(foldedKey(project), JSON.stringify([...refs]));
    } catch {
      // unavailable storage: the fold still holds until the pane is drawn afresh
    }
  };
  return [folded, toggle];
}

export function NextPane({
  board,
  project,
  projectName,
  rows,
  onPick,
  onClose,
}: {
  board: NextBoard;
  project: string;
  /** Named beside the pane's heading, so which project's order this is never has to be inferred. */
  projectName: string;
  /** What a lane's rows need, as the item pane's lists have it: another project's member opens that project with the
   *  item selected, and one whose plan is not loaded has nowhere to go. */
  rows: Rows;
  /** Select an item of this project, from a tile. */
  onPick: (ref: string) => void;
  onClose: () => void;
}) {
  const { colourOf, hidden } = rows;
  const [folded, toggle] = useFolded(project);
  // The tiles whose whole lane is listed, past the first `MEMBERS_SHOWN`.
  const [listedWhole, setListedWhole] = useState<ReadonlySet<string>>(new Set());
  const toggleWhole = (ref: string) =>
    setListedWhole((current) => {
      const refs = new Set(current);
      if (!refs.delete(ref)) refs.add(ref);
      return refs;
    });

  const member = (m: BoardMember) => (
    <li key={m.ref}>
      <ExpandableRow
        className="next-tile__member"
        itemRef={m.ref}
        // `nextBoard` drops a dangling dependency, so a member with no item is one whose plan is not loaded.
        item={m.item === null ? "plan-not-loaded" : rows.resolve(m.ref)}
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
    // Members, none of them open: everything it waits on is done (`nextBoard` lists only open members).
    const finished = t.progress !== null && !hasLane;
    const open = hasLane && !folded.has(t.ref);
    const status = STATUSES[t.item.status];
    const rest = t.members.length - MEMBERS_SHOWN;
    const whole = rest > 0 && listedWhole.has(t.ref);
    return (
      <li key={t.ref} className="next-tile" data-hidden={hidden.has(t.ref)}>
        <div className="next-tile__head">
          <button className="next-tile__main" onClick={() => onPick(t.ref)} title={t.item.title}>
            <span className="next__pos">{t.position}</span>
            {/* Named rather than hovered, as `ItemRow`'s is, so the button's title shows over the whole head. Left out,
                slot and all so the ref starts the line, where the bar stands in for it by the rule a row's ring does
                (`ringStandsIn`): a to-do tile whose bar has something done or in review (Alden, 2026-12-22). A tile
                whose members are all done has no lane for a bar to count, so it draws what a row in a list would, the
                full ring in the icon's slot (Alden, 2026-12-23): a full bar over nothing read as an empty item. */}
            {finished ? (
              <span className="next-tile__status" style={{ color: status.colour }} aria-label={status.label}>
                <StatusSlot status={t.item.status} progress={t.progress} />
              </span>
            ) : !ringStandsIn(t.item.status, t.progress) && (
              <span className="next-tile__status" style={{ color: status.colour }} aria-label={status.label}>
                <StatusIcon status={t.item.status} />
              </span>
            )}
            <span className="next__id" style={{ color: colourOf(t.ref) }}>
              {t.ref}
            </span>
            <span className="next-tile__title">{t.item.title}</span>
            {t.progress !== null && !finished && (
              <span className="next-tile__progress" title={progressTitle(t.progress)}>
                <span className="next-tile__bar">
                  {/* done's and review's own colours, from STATUSES rather than a copy in the stylesheet that a change
                      would miss */}
                  <i style={{ width: `${(100 * t.progress.done) / t.progress.total}%`, background: STATUSES.done.colour }} />
                  <i style={{ width: `${(100 * t.progress.review) / t.progress.total}%`, background: STATUSES.review.colour }} />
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
              {open ? "▾" : t.members.length > 0 ? `▸ ${t.members.length}` : "▸"}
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
            {t.elsewhere.length > 0 && <li className="next-tile__note">
                {/* Each ref opens its item, as a row does: the note says where to look, and a click goes there. */}
                {t.elsewhere.map((place, index) => (
                  <span key={place.ref}>
                    {index > 0 && "; "}
                    {describePlaceWith(place, (ref) => (
                      <button key={ref} className="next-tile__note-ref" style={{ color: colourOf(ref) }} onClick={() => onPick(ref)}>
                        {ref}
                      </button>
                    ))}
                  </span>
                ))}
              </li>}
          </ul>
        )}
      </li>
    );
  };

  return (
    <aside className="detail" aria-label="Next">
      <div className="detail__head">
        <span className="next__head">
          <span className="detail__id">Next</span>
          <span className="next__project">{projectName}</span>
        </span>
        <button className="detail__close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="next-board">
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
    </aside>
  );
}
