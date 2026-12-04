/**
 * `attraverso compacted`: what Claude Code's `SessionStart` hook on `compact` runs, printing the filing checklist into
 * the session's context (`CTX-18.3`).
 *
 * **Why after a compaction.** A compaction summary holds a session's medium-term memory (work in flight, dead ends, how
 * to do things, the person's words), and is otherwise thrown away. A session *ending* is no moment to file it, since a
 * conversation is abandoned rather than closed (`CTX-10`); a compaction always comes, and the summary is the session's
 * whole context just then. So this is the moment the checklist arrives, and a hook's stdout becomes context.
 *
 * **Where each kind goes is the prompt's whole job**, because the cheap path gets over-used (`CTX-2`): without
 * destinations, everything would land in one place. So the checklist names one per kind, and says skipping is fine.
 *
 * **LOG items are one per topic and added to** by later compactions of the same session (a comment with the new
 * refs), so the hook finds the ones this session already wrote, from its transcript, and lists them. The summary may name them too, but a
 * summary is a model's choice of what to keep, and the transcript is the record.
 *
 * Nothing here may fail the hook: a transcript that can't be read just means no list.
 */
import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";

/** A LOG item this session created: which project, its ref, and its title as written. */
export interface LogItem {
  project: string;
  ref: string;
  title: string;
}

/**
 * The longest body a LOG item should have: one sentence on its topic, and no room for an account of the session. Its
 * refs go in comments instead, which link the same way (an item's mentions are read from its comments too) and are
 * as many as a topic needs, where refs in a capped body would be limited by the cap.
 */
export const LOG_MAX_BODY = 200;

/**
 * The LOG items created in a transcript, in the order they were created. A `create_item` call (from any server name
 * the tools are mounted under) with area `LOG`, or a ref in it, matched to its result's `created LOG-n` line: the
 * call says the project, and only the reply says which ref was allocated. A call that failed has no such line, so it
 * is not counted.
 */
export async function logItemsIn(transcriptPath: string): Promise<LogItem[]> {
  if (!existsSync(transcriptPath)) return [];
  const asked = new Map<string, { project: string; title: string }>(); // tool_use id -> call
  const made: LogItem[] = [];
  const lines = createInterface({ input: createReadStream(transcriptPath, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    // A transcript can run to gigabytes, so only lines that could matter are parsed.
    if (!line.includes("create_item") && !line.includes("created LOG-")) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    for (const part of contentOf(entry)) {
      if (part.type === "tool_use" && typeof part.name === "string" && /(^|__)create_item$/.test(part.name)) {
        const input = (part.input ?? {}) as Record<string, unknown>;
        const isLog = input.area === "LOG" || (typeof input.ref === "string" && input.ref.startsWith("LOG-"));
        if (isLog && typeof part.id === "string" && typeof input.project === "string") {
          asked.set(part.id, { project: input.project, title: typeof input.title === "string" ? input.title : "" });
        }
      } else if (part.type === "tool_result" && typeof part.tool_use_id === "string") {
        const call = asked.get(part.tool_use_id);
        const ref = call === undefined ? undefined : /^created (LOG-\d+)\b/.exec(resultText(part.content))?.[1];
        if (call !== undefined && ref !== undefined) made.push({ project: call.project, ref, title: call.title });
      }
    }
  }
  return made;
}

type Part = { type?: unknown; name?: unknown; id?: unknown; input?: unknown; tool_use_id?: unknown; content?: unknown };

function contentOf(entry: unknown): Part[] {
  const content = (entry as { message?: { content?: unknown } } | null)?.message?.content;
  return Array.isArray(content) ? (content as Part[]) : [];
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n");
  return "";
}

/** The checklist, ending with the LOG items this session already wrote, if any. */
export function checklist(earlier: LogItem[]): string {
  const written =
    earlier.length === 0
      ? "This session hasn't written any LOG items yet."
      : [
          "LOG items this session already wrote. For a topic one of these covers, add a comment with its new refs; add a new LOG item only for a new topic:",
          ...earlier.map((item) => `  - ${item.project}:${item.ref} ${item.title}`),
        ].join("\n");
  return `attraverso: this session was just compacted. Before carrying on, file what the summary holds that the plan doesn't, so the next session has it too. Use the attraverso tools. Skip whatever the plan already says, and anything that was only conversation: filing nothing is fine.

1. File each thing where its reader will look for it:
   - work in flight, or what this session did to an item ("migration tested on staging", "#194 merged"): add_comment on that item.
   - a dead end (what was tried, and why it didn't work): add_comment on the item it was for.
   - a how-to, or how a part of the system works: an item with status \`context\`. search_plan first, and edit the one that exists rather than adding a second.
   - something the person decided or asked for, in their words: a \`user\` source (edit_item's \`sources\`) on the claim it shaped, quoting them.
2. Then one LOG item per topic this session worked on, in that topic's project: create_item with area "LOG", status "done", a title of a few words naming the topic, and a body of one short sentence on what the topic is, within the LOG area's body limit. Then add_comment on it listing the refs of the items it filed into or relied on, and nothing else (\`key:REF\` for another project's). Those refs are its links: each of those items will list this LOG item among its links. On a LOG item written earlier, add a comment with only the new refs. No account of what happened, in the body or a comment: that is on the items now. If the project's LOG area has no body limit yet (list_areas shows it), set one first: set_area with key "LOG", name "Log", max_body ${LOG_MAX_BODY}.

${written}
`;
}

/** The hook's entry point: Claude Code passes the session as JSON on stdin. Prints the checklist to stdout. */
export async function runCompacted(stdin: string): Promise<void> {
  let transcript: string | undefined;
  try {
    const path = (JSON.parse(stdin) as { transcript_path?: unknown }).transcript_path;
    if (typeof path === "string") transcript = path;
  } catch {
    // Run by hand, or by a host that passes nothing: the checklist still applies, without the list.
  }
  let earlier: LogItem[] = [];
  try {
    if (transcript !== undefined) earlier = await logItemsIn(transcript);
  } catch (error) {
    process.stderr.write(`attraverso compacted: couldn't read the transcript: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.stdout.write(checklist(earlier));
}
