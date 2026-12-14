/**
 * The Next pane (`VIEW-75.1`, `PROJ-16`): Now, then the Next list, each entry a tile, a push's open work listed
 * under it. Drawn from `nextBoard`, the layout `get_project` uses, so the pane and the text a session reads put every
 * item in the same place and number Next the same way; this file only draws it.
 *
 * - **A tile is a jump, as the rows were**: clicking it, or a member, selects that item, which the graph and the detail
 *   pane already follow. A member of another project is shown with its key, and clicking it opens that project with
 *   the item selected, as a card in a nested plan's box on the graph does (Alden, 2026-12-14: it had done nothing, to
 *   keep the place, and read as broken). One whose plan is not loaded has nothing to open, so does nothing.
 * - **A tile with members folds**, from its own button so that clicking the tile still selects it. What is folded is
 *   kept in this browser per project, since a push folded away is folded away until it is wanted again.
 * - **Filtered out of the graph is dimmed, never dropped**, as before: the agreed order is the agreed order.
 */
import { useState } from "react";
import { z } from "zod/mini";
import { describePlace, MEMBERS_SHOWN, type BoardMember, type BoardTile, type NextBoard } from "../scripts/nextBoard";
import { splitScope, STATUSES } from "../scripts/tickets";
import { readStored } from "./stored";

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
  colourOf,
  hidden,
  onPick,
  onOpenElsewhere,
  onClose,
}: {
  board: NextBoard;
  project: string;
  /** A ref's area colour, another project's `key:REF` included when its plan is loaded; undefined draws it uncoloured. */
  colourOf: (ref: string) => string | undefined;
  /** Refs filtered out of the graph, dimmed here. */
  hidden: ReadonlySet<string>;
  /** Select an item of this project. */
  onPick: (ref: string) => void;
  /** Open another loaded project with this item of its selected. */
  onOpenElsewhere: (project: string, ref: string) => void;
  onClose: () => void;
}) {
  const [folded, toggle] = useFolded(project);

  const member = (m: BoardMember) => {
    const scope = splitScope(m.ref);
    const ref = scope?.ref ?? m.ref;
    const status = m.item === null ? null : STATUSES[m.item.status];
    return (
      <li key={m.ref}>
        <button
          className="next-tile__member"
          data-hidden={scope === null && hidden.has(m.ref)}
          disabled={m.item === null}
          onClick={() => (scope === null ? onPick(m.ref) : onOpenElsewhere(scope.project, scope.ref))}
        >
          <span className="next-tile__status" style={{ color: status?.colour }} title={status?.label ?? "its plan is not loaded"}>
            {status?.icon ?? "?"}
          </span>
          <span className="next__id" style={{ color: colourOf(m.ref) }}>
            {scope !== null && <span className="next-tile__key">{scope.project}:</span>}
            {ref}
          </span>
          <span className="next__title">{m.item?.title ?? "its plan is not loaded"}</span>
          {m.children !== null && (
            <span className="next-tile__count">
              {m.children.open} of {m.children.total} open
            </span>
          )}
          {/* An entry on Next drawn here rather than as its own tile keeps its number, said where the item is. */}
          {m.position !== null && (
            <span className="next-tile__place" title={`Number ${m.position} on Next`}>
              #{m.position}
            </span>
          )}
        </button>
      </li>
    );
  };

  // Now's tiles are numbered by their place on Next too, so every number on the list is drawn where its item is.
  const tile = (t: BoardTile) => {
    const hasLane = t.members.length > 0 || t.elsewhere.length > 0;
    const open = hasLane && !folded.has(t.ref);
    const status = STATUSES[t.item.status];
    const rest = t.members.length - MEMBERS_SHOWN;
    return (
      <li key={t.ref} className="next-tile" data-hidden={hidden.has(t.ref)}>
        <div className="next-tile__head">
          <button className="next-tile__main" onClick={() => onPick(t.ref)}>
            <span className="next__pos">{t.position}</span>
            <span className="next-tile__status" style={{ color: status.colour }} title={status.label}>
              {status.icon}
            </span>
            <span className="next__id" style={{ color: colourOf(t.ref) }}>
              {t.ref}
            </span>
            <span className="next-tile__title">{t.item.title}</span>
            {t.progress !== null && (
              <span className="next-tile__progress">
                <span className="next-tile__bar">
                  {/* done's own colour, from STATUSES rather than a copy in the stylesheet that a change would miss */}
                  <i style={{ width: `${Math.round((100 * t.progress.done) / t.progress.total)}%`, background: STATUSES.done.colour }} />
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
            {t.members.slice(0, MEMBERS_SHOWN).map(member)}
            {rest > 0 && (
              <li>
                <button className="next-tile__more" onClick={() => onPick(t.ref)}>
                  and {rest} more
                </button>
              </li>
            )}
            {t.elsewhere.length > 0 && <li className="next-tile__note">drawn above: {t.elsewhere.map(describePlace).join("; ")}</li>}
          </ul>
        )}
      </li>
    );
  };

  return (
    <aside className="detail" aria-label="Next">
      <div className="detail__head">
        <span className="detail__id">Next</span>
        <button className="detail__close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="next-board">
        {board.now.length > 0 && (
          <section aria-label="Now">
            <h3 className="next-board__section">Now</h3>
            <ul className="next-board__tiles">{board.now.map((t) => tile(t))}</ul>
          </section>
        )}
        {board.next.length > 0 && (
          <section aria-label="Next entries">
            <h3 className="next-board__section">Next</h3>
            <ul className="next-board__tiles">{board.next.map((t) => tile(t))}</ul>
          </section>
        )}
      </div>
    </aside>
  );
}
