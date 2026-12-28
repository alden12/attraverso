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
 * **File first, then carry on** (Alden, 2026-12-28): a compaction usually lands mid-task, and its summary ends on what to
 * do next, so a session went on with that and filed late or only once reminded.
 *
 * **Where to file, said before what** (2026-12-05, from running it in a cloud session): a hosted plan's tools can share
 * these tools' names, so a session would file there with no error to say so; and a cloud container's disk goes with it,
 * so filing there only counts once it is pushed.
 *
 * **One LOG comment per compaction**, not per topic: deciding what counts as a topic made a LOG item for a single
 * comment, and a compaction is the unit that exists. **It is a record, in the past tense** (Alden, 2026-12-04): what
 * happened in that stretch. One saying where things stand was wrong within the hour (a PR "waiting on review" got
 * reviewed, an approach "in progress" got dropped), while what was done and decided then stays true; what is open or
 * next already has places kept current, statuses and the Next list. Its refs come last, and link as any mention does.
 *
 * **On its week's item** (Alden, 2026-12-28): an item each made 35 in under four weeks. A comment is only ever added, so
 * two sessions in one week never rewrite each other's, and each has a comment's own 800 characters however busy the week
 * is. The week is named by its Monday, so every session looks for the same title. An area with `show_recent` set has
 * get_project show its newest items with their newest comments, which is how the next conversation reads what was worked
 * on lately. The checklist sets that up only where there is no LOG area yet (`DIST-18`, so the README needs no setup
 * step), after which the settings are the project owner's to change, and never overwritten.
 */

/** The checklist. Fixed text: everything it needs to know is in the conversation it lands in. */
export const CHECKLIST = `attraverso: this conversation was just compacted. File what the summary holds that the plan doesn't, with the attraverso tools, so whoever reads the plan next has it. Skip what the plan already says and anything that was only conversation; filing nothing is fine.

Do this first, before carrying on with anything else, even when the summary ends partway through a task.

File into this checkout's plan (its attraverso.yaml files). If the plan tools you have write somewhere else, such as a hosted plan, use this checkout's own server instead. In a cloud session, commit and push the plan files you changed, on your own branch, since the container's disk does not outlast it.

1. Update what exists. On each item the summary touched, add what it's missing: progress or a dead end (and why) as a comment, a status that moved with set_status, a change to what the item says with edit_item. search_plan before deciding something isn't there.
2. Create what's missing: an item for work not yet captured, or a \`context\` item for how something works or how to do it. Only when it stands on its own; a fact about one item is a comment on that item.
3. Keep where things came from. When something you file came from a source, attach it with \`sources\`: the person's decision or request in their own words (\`user\`), the command that showed it (\`test\`), the URL (\`search\`), the doc (\`docs\`), the pinned lines (\`code\`). A link or PR number only the summary has goes beside the claim it backs, in the body or comment you're writing.
4. Record this compaction, as one comment on this week's item in area "LOG" of the project it mostly worked on. If list_areas shows the project has no LOG area yet, set it up first with set_area: key "LOG", name "Log" and show_recent 2; an existing LOG area's settings are the owner's, so leave them. Find the week's item with list_items (area "LOG"): its title is "Week of " and the date of this week's Monday, such as "Week of 2026-12-28". If there is none, create_item it, status "done", with no body. Then add_comment on it: a few words in bold on what the compaction covered, then what happened in it, in the past tense and about 500 characters: what was done, decided, tried and dropped (and why). Never how things stand now, which goes stale within the hour; what is open or next lives in statuses, the Next list and comments, which are kept current. End it with "Refs: " and every item this compaction filed into or relied on (\`key:REF\` for another project's): those are its links. Nothing else goes in it; the rest is on the items.
`;

/** The hook's entry point. Claude Code passes the session as JSON on stdin, which the checklist has no use for. */
export function runCompacted(): void {
  process.stdout.write(CHECKLIST);
}
