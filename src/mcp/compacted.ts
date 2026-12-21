/**
 * `attraverso compacted`: what Claude Code's `SessionStart` hook on `compact` runs, printing the filing checklist into
 * the conversation's context (`CTX-18.3`).
 *
 * **Why after a compaction.** A compaction summary holds the conversation's medium-term memory (work in flight, dead
 * ends, how to do things, the person's words), and is otherwise thrown away. A conversation has no start or end to
 * file it at (`CTX-10`): it is one long stream of topics, abandoned rather than closed. A compaction is the one
 * checkpoint that reliably comes, and the summary is the conversation's whole context just then. So this is the
 * moment the checklist arrives, and a hook's stdout becomes context.
 *
 * **The four jobs** (decided with Alden, 2026-12-04): update what exists, create what's missing, keep where things
 * came from, and record the compaction. **Where each kind goes is the prompt's whole job**, because the cheap path
 * gets over-used (`CTX-2`): without destinations, everything would land in one place. So the checklist names one per
 * kind, says a fact about one item stays on that item, and says skipping is fine.
 *
 * **One LOG item per compaction**, not per topic: deciding what counts as a topic made a LOG item for a single
 * comment, and a compaction is the unit that exists. **It is a record, in the past tense** (Alden, 2026-12-04): what
 * happened in that stretch, titled "Compaction: ..." so it reads as a log entry and not as context. A body saying where
 * things stand was wrong within the hour (a PR "waiting on review" got reviewed, an approach "in progress" got dropped),
 * while what was done and decided then stays true; what is open or next already has places kept current, statuses and
 * the Next list. Its body is capped by the area, and the checklist sets that up only where there is no LOG area yet
 * (`DIST-18`, so the README needs no setup step): a name, a 500-character cap and the newest three shown, after which
 * the settings are the project owner's to change, and never overwritten. Its refs go in a comment, because they link
 * the same way (an item's mentions are read from its comments too) and are as many as the compaction touched, where
 * refs in a capped body would be limited by the cap. An area with `show_recent` set has get_project show the newest few, which
 * is how the next conversation reads what was worked on lately.
 */

/** The checklist. Fixed text: everything it needs to know is in the conversation it lands in. */
export const CHECKLIST = `attraverso: this conversation was just compacted. File what the summary holds that the plan doesn't, with the attraverso tools, so whoever reads the plan next has it. Skip what the plan already says and anything that was only conversation; filing nothing is fine.

1. Update what exists. On each item the summary touched, add what it's missing: progress or a dead end (and why) as a comment, a status that moved with set_status, a change to what the item says with edit_item. search_plan before deciding something isn't there.
2. Create what's missing: an item for work not yet captured, or a \`context\` item for how something works or how to do it. Only when it stands on its own; a fact about one item is a comment on that item.
3. Keep where things came from. When something you file came from a source, attach it with \`sources\`: the person's decision or request in their own words (\`user\`), the command that showed it (\`test\`), the URL (\`search\`), the doc (\`docs\`), the pinned lines (\`code\`). A link or PR number only the summary has goes beside the claim it backs, in the body or comment you're writing.
4. Record this compaction. If list_areas shows the project has no LOG area yet, set it up first with set_area: key "LOG", name "Log", max_body 500 and show_recent 3; an existing LOG area's settings are the owner's, so leave them. Then create_item in area "LOG" of the project this compaction mostly worked on, status "done", a title starting "Compaction: " and then a few words on what it covered, and a body in the past tense on what happened in it, within the area's limit: what was done, decided, tried and dropped (and why). Never how things stand now, which goes stale within the hour; what is open or next lives in statuses, the Next list and comments, which are kept current. Then add_comment on it listing the refs of every item this compaction filed into or relied on (\`key:REF\` for another project's): those are its links. Nothing else goes in it; the rest is on the items.
`;

/** The hook's entry point. Claude Code passes the session as JSON on stdin, which the checklist has no use for. */
export function runCompacted(): void {
  process.stdout.write(CHECKLIST);
}
