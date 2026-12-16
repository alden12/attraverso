/**
 * What an item depends on, in the item pane, as rows the Next pane's lanes use (`ItemRow`): status, ref and title,
 * a click away from each. It was one line of refs, `depends on: A, B, C`, which said nothing about any of them
 * without opening each in turn (Alden, 2026-12-15). A section like the others below the prose, so it folds, and
 * says how many it holds when folded.
 *
 * In the order the item lists them, which is the order they were written in: a ranking here would be a second
 * opinion on an order nobody asked for.
 */
import { ItemRow } from "./ItemRow";
import { Section } from "./Section";
import type { RoadmapItem } from "../scripts/tickets";
import type { Missing } from "./ItemRow";

interface Props {
  deps: readonly string[];
  /** The item a ref names, this plan's or another loaded plan's, or why there is none. */
  resolve: (ref: string) => RoadmapItem | Missing;
  colourOf: (ref: string) => string | undefined;
  /** Filtered out of the graph, so dimmed. */
  hidden: ReadonlySet<string>;
  /** Where a click on a ref goes, or undefined when it has nowhere to go. */
  pick: (ref: string) => (() => void) | undefined;
  open: boolean;
  onToggle: () => void;
}

export function Dependencies({ deps, resolve, colourOf, hidden, pick, open, onToggle }: Props) {
  return (
    <Section title="Depends on" count={deps.length} open={open} onToggle={onToggle}>
      <ul className="dependencies">
        {deps.map((dep) => (
          <li key={dep}>
            <ItemRow itemRef={dep} item={resolve(dep)} colour={colourOf(dep)} hidden={hidden.has(dep)} onPick={pick(dep)} />
          </li>
        ))}
      </ul>
    </Section>
  );
}
