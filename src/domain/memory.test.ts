/**
 * Context-memory domain tests: context items through the old section interface (CTX-19.2), and resume
 * assembling the pack.
 */
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb } from "../db/testing";
import { areas, events, comments } from "../db/schema";
import { createProject, setDirection } from "./projects";
import { createItem, deleteItem, setStatus } from "./items";
import { setNext } from "./next";
import { getSection, listSections, setSection, PROTOCOL_HEADING } from "./context";
import { addComment, deleteComment, editComment, listComments, MAX_BODY, shortCommentId } from "./comments";
import { FULL_BOARD_LIMIT, MAX_RECENT_BODY, MAX_RECENT_COMMENT, resumeProject } from "./memory";
import { MAX_SHOW_RECENT, setArea } from "./areas";

const ACTOR = "test";

/** A project-level comment, inserted the way the importer does. `addComment` refuses these since `CTX-15`, so
 *  a test about reading legacy ones has to arrive by the same route they now only ever arrive by. */
const legacyProjectComment = (db: Awaited<ReturnType<typeof freshDb>>["db"], projectId: string, body: string, audience = "user") =>
  db.insert(comments).values({ projectId, itemId: null, body, audience, actor: ACTOR });
const project = (db: Awaited<ReturnType<typeof freshDb>>["db"], ownerId: string) =>
  createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);

describe("context items through the section interface (CTX-19.2)", () => {
  it("sets by heading, revises in place, and logs created then updated", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setSection(db, { projectId: p.id, heading: "Goals", content: "ship the MVP" }, ACTOR);
    const revised = await setSection(db, { projectId: p.id, heading: "Goals", content: "ship the MVP, then dogfood" }, ACTOR);
    const sections = await listSections(db, p.id);
    expect(sections).toHaveLength(1); // same title revised, not duplicated
    expect(revised).toMatchObject({ ref: "ABOUT-1", content: "ship the MVP, then dogfood" });
    // An item like any other: created in ABOUT with status context, and logged as an item.
    const kinds = (await db.select().from(events).where(eq(events.entityType, "item"))).map((e) => e.kind);
    expect(kinds).toEqual(["created", "edited"]);
    await close();
  });

  it("lists them by ref, which is the order they were introduced in within ABOUT", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setSection(db, { projectId: p.id, heading: "Goals", content: "a" }, ACTOR);
    await setSection(db, { projectId: p.id, heading: "Open questions", content: "b" }, ACTOR);
    await setSection(db, { projectId: p.id, heading: "Assumptions", content: "c" }, ACTOR);
    await setSection(db, { projectId: p.id, heading: "Goals", content: "a2" }, ACTOR); // revise keeps position
    expect((await listSections(db, p.id)).map((s) => s.heading)).toEqual(["Goals", "Open questions", "Assumptions"]);
    await close();
  });

  it("reads a single section by heading, and returns null for an unknown one", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setSection(db, { projectId: p.id, heading: "Goals", content: "ship it" }, ACTOR);
    expect((await getSection(db, p.id, "Goals"))?.content).toBe("ship it");
    expect((await getSection(db, p.id, "ABOUT-1"))?.heading).toBe("Goals"); // by ref, too
    expect(await getSection(db, p.id, "Nope")).toBeNull();
    await close();
  });

  it("refuses a title two context items share, naming both, rather than picking one", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await createItem(db, { projectId: p.id, area: "DATA", title: "Notes", status: "context" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "VIEW", title: "Notes", status: "context" }, ACTOR);
    await expect(getSection(db, p.id, "Notes")).rejects.toThrow(/DATA-1 and VIEW-1/);
    await close();
  });

  it("keeps the protocol: found by its own name, and never deleted", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setSection(db, { projectId: p.id, heading: PROTOCOL_HEADING, content: "open with get_project" }, ACTOR);
    expect(await getSection(db, p.id, PROTOCOL_HEADING)).toMatchObject({ ref: "ABOUT-1", heading: "Protocol: How to work on this project" });
    await expect(deleteItem(db, { projectId: p.id, ref: "ABOUT-1" }, ACTOR)).rejects.toThrow(/protocol, which can't be deleted/);
    await close();
  });

  it("points the project at a new protocol in the item's own transaction, and logs that it did", async () => {
    // Against server Postgres nothing rebuilds the pointer from the file, so an item committed without it would be
    // a protocol `get_project` never shows, and the next write of `protocol` would make a second one.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const created = await setSection(db, { projectId: p.id, heading: PROTOCOL_HEADING, content: "open with get_project" }, ACTOR);
    const log = await db.select().from(events).where(eq(events.projectId, p.id));
    const pointer = log.find((e) => e.kind === "protocol-changed");
    expect(pointer).toMatchObject({ entityType: "project", entityId: p.id });
    expect(JSON.parse(pointer!.after!)).toEqual({ protocolItemId: created.id });
    // One operation: the item's creation and the pointer share its transaction, so they commit or fail together.
    expect(log.find((e) => e.kind === "created" && e.entityId === created.id)).toBeDefined();
    // A second write edits that one rather than creating another.
    await setSection(db, { projectId: p.id, heading: PROTOCOL_HEADING, content: "revised" }, ACTOR);
    expect((await listSections(db, p.id)).map((s) => s.ref)).toEqual(["ABOUT-1"]);
    await close();
  });

  it("writes to a ref only when it names a live context item, and never creates one titled with a ref", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setSection(db, { projectId: p.id, heading: "Goals", content: "a" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    // An existing context item, by ref: edited.
    expect(await setSection(db, { projectId: p.id, heading: "ABOUT-1", content: "a2" }, ACTOR)).toMatchObject({ ref: "ABOUT-1", heading: "Goals", content: "a2" });
    // A ticket's ref, a missing ref, and a nested one: refused, and nothing was created.
    for (const ref of ["MCP-1", "ABOUT-9", "ABOUT-1.1"])
      await expect(setSection(db, { projectId: p.id, heading: ref, content: "x" }, ACTOR)).rejects.toThrow(`no context item ${ref}`);
    expect((await listSections(db, p.id)).map((s) => s.ref)).toEqual(["ABOUT-1"]);
    await close();
  });
});

describe("resume", () => {
  it("carries the newest items of an area that sets show_recent, bodies and all, and nothing for one that doesn't (CTX-18.3)", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    for (const n of [1, 2, 3, 4]) await createItem(db, { projectId: p.id, area: "LOG", title: `compaction ${n}`, status: "done", body: `state ${n}` }, ACTOR);
    await deleteItem(db, { projectId: p.id, ref: "LOG-4" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    expect((await resumeProject(db, p.id)).recent).toEqual([]);

    await setArea(db, p.id, { key: "LOG", name: "Log", showRecent: 2 }, ACTOR);
    const { recent } = await resumeProject(db, p.id);
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({ area: "LOG", name: "Log" });
    // Newest first, the deleted one skipped, done items included: a LOG item is done the moment it is written.
    expect(recent[0]!.items.map(({ ref, title, body }) => ({ ref, title, body }))).toEqual([
      { ref: "LOG-3", title: "compaction 3", body: "state 3" },
      { ref: "LOG-2", title: "compaction 2", body: "state 2" },
    ]);
    await close();
  });

  it("leaves out an item with sub-items, so a LOG's week never takes the place of one of its compactions", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await createItem(db, { projectId: p.id, area: "LOG", title: "Week of 2026-12-21", status: "done" }, ACTOR);
    await createItem(db, { projectId: p.id, parent: "LOG-1", title: "last week's", status: "done" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "LOG", title: "Week of 2026-12-28", status: "done" }, ACTOR);
    await createItem(db, { projectId: p.id, parent: "LOG-2", title: "this week's", status: "done" }, ACTOR);
    await setArea(db, p.id, { key: "LOG", showRecent: 2 }, ACTOR);
    expect((await resumeProject(db, p.id)).recent[0]!.items.map((item) => item.ref)).toEqual(["LOG-2.1", "LOG-1.1"]);
    await close();
  });

  it("bounds the recent block on read, whatever the plan file says (CTX-18.3)", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const long = "x".repeat(MAX_RECENT_BODY + 50);
    for (let n = 0; n < MAX_SHOW_RECENT + 3; n++) await createItem(db, { projectId: p.id, area: "LOG", title: `compaction ${n}`, status: "done", body: long }, ACTOR);
    await createItem(db, { projectId: p.id, area: "LOG", title: "short", status: "done", body: "fits" }, ACTOR);
    await setArea(db, p.id, { key: "LOG", showRecent: 2 }, ACTOR);
    // What a hand-edited or merged plan file can hold: setArea refuses it, the loader does not.
    await db.update(areas).set({ showRecent: 50 }).where(eq(areas.key, "LOG"));

    // No body limit on the area: at most MAX_SHOW_RECENT items, each long body cut to MAX_RECENT_BODY and saying so.
    let items = (await resumeProject(db, p.id)).recent[0]!.items;
    expect(items).toHaveLength(MAX_SHOW_RECENT);
    expect(items[0]!.body).toBe("fits");
    expect(items[1]!.body).toBe(`${"x".repeat(MAX_RECENT_BODY)} [cut: get_item for the rest]`);

    // A limit on the area cuts to it, including bodies written before it was set, which loading never checks.
    await setArea(db, p.id, { key: "LOG", maxBody: 100 }, ACTOR);
    items = (await resumeProject(db, p.id)).recent[0]!.items;
    expect(items[1]!.body).toBe(`${"x".repeat(100)} [cut: get_item for the rest]`);
    expect(items[0]!.body).toBe("fits");
    await close();
  });

  it("carries each recent item's newest two comments on one line, cut at a word (CTX-18.3)", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const log = await createItem(db, { projectId: p.id, area: "LOG", title: "compaction", status: "done", body: "where things stand" }, ACTOR);
    const quiet = await createItem(db, { projectId: p.id, area: "LOG", title: "no comments", status: "done" }, ACTOR);
    await setArea(db, p.id, { key: "LOG", showRecent: 3 }, ACTOR);
    await addComment(db, { projectId: p.id, body: "the oldest, left out", itemId: log.id }, ACTOR);
    await addComment(db, { projectId: p.id, body: "CTX-18.3, CTX-18,\nIMP-22", itemId: log.id }, ACTOR);
    await addComment(db, { projectId: p.id, body: `${"word ".repeat(60)}end`, itemId: log.id }, ACTOR);

    const [newest, older] = (await resumeProject(db, p.id)).recent[0]!.items;
    expect(newest!.ref).toBe(quiet.ref);
    expect(newest!.comments).toEqual([]);
    const [long, refs] = older!.comments;
    expect(older!.comments).toHaveLength(2);
    // Newest first, on one line, a long one cut at a word with an ellipsis.
    expect(long!.endsWith("word…")).toBe(true);
    expect(long!.length).toBeLessThanOrEqual(MAX_RECENT_COMMENT);
    expect(refs).toBe("CTX-18.3, CTX-18, IMP-22");
    await close();
  });

  it("assembles direction, sections and open tickets", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setDirection(db, p.id, "Durable project memory", ACTOR);
    await setSection(db, { projectId: p.id, heading: "Open questions", content: "how to split files?" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    const done = await createItem(db, { projectId: p.id, area: "DATA", title: "schema", status: "done" }, ACTOR);
    // Known rather than to do (CTX-19), so off the board as done is.
    await createItem(db, { projectId: p.id, area: "DATA", title: "the storage model", status: "context" }, ACTOR);

    const pack = await resumeProject(db, p.id);
    expect(pack.project.direction).toBe("Durable project memory");
    // Named, not carried (CTX-4): the pack is an index, and the body is one get_item away. Context items
    // (CTX-19.2) are listed here, whether written as a section or created as one, and not on the board.
    expect(pack.contextItems).toEqual([
      { ref: "ABOUT-1", title: "Open questions", depth: 0 },
      { ref: "DATA-2", title: "the storage model", depth: 0 },
    ]);
    // Two open items is well under FULL_BOARD_LIMIT, so the whole board is carried, after an empty Next.
    expect(pack.board).toEqual({
      kind: "full",
      groups: { next: [], hidden: [] },
      items: [{ ref: "MCP-1", status: "to-do", title: "server" }], // DATA-1 is done, excluded
    });
    expect(done.status).toBe("done");
    await close();
  });

  it("keeps carrying the whole board up to FULL_BOARD_LIMIT, then trims to Next (PROJ-8)", async () => {
    // A threshold rather than a truncation: the first 30 of 128 by (area, sort_path) would be an alphabetical
    // prefix presented as a board. So the board is carried whole or replaced, and never sliced.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    for (let n = 0; n < FULL_BOARD_LIMIT; n++) await createItem(db, { projectId: p.id, area: "MCP", title: `t${n}` }, ACTOR);
    expect((await resumeProject(db, p.id)).board.kind).toBe("full");

    await createItem(db, { projectId: p.id, area: "MCP", title: "one over" }, ACTOR);
    expect((await resumeProject(db, p.id)).board.kind).toBe("trimmed");
    await close();
  });

  it("shows what is in flight and what was agreed next, and counts the rest by status (PROJ-8, PROJ-16)", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    for (let n = 0; n < FULL_BOARD_LIMIT + 1; n++) await createItem(db, { projectId: p.id, area: "MCP", title: `t${n}` }, ACTOR);
    await setStatus(db, { projectId: p.id, ref: "MCP-1", status: "in-progress" }, ACTOR);
    await setStatus(db, { projectId: p.id, ref: "MCP-2", status: "in-progress" }, ACTOR);
    await setStatus(db, { projectId: p.id, ref: "MCP-3", status: "planning" }, ACTOR);
    await setNext(db, p.id, ["MCP-4", "MCP-2"], ACTOR);

    const { board } = await resumeProject(db, p.id);
    if (board.kind !== "trimmed") throw new Error("expected a trimmed board");
    // MCP-2 is in flight and agreed next: drawn at its place, after MCP-4, since a status outranks nothing. MCP-1 is
    // in flight but not on Next, so it is only counted.
    expect(board.groups.next.map((tile) => tile.ref)).toEqual(["MCP-4", "MCP-2"]);
    expect(board.groups.hidden).toEqual([]);
    // Exactly the open items not listed above, so the count can never overlap what was just printed.
    expect(board.held.total).toBe(FULL_BOARD_LIMIT + 1 - 2);
    expect(board.held.byStatus).toEqual([
      { status: "to-do", count: FULL_BOARD_LIMIT + 1 - 4 },
      { status: "in-progress", count: 1 },
      { status: "planning", count: 1 },
    ]);
    await close();
  });

  it("leads a small board with Next too, listing only the open items they do not draw (PROJ-16)", async () => {
    // The same board on a project of any size, so `get_project` never shows Next differently from `set_next`.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await createItem(db, { projectId: p.id, area: "MCP", title: "a piece" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "MCP", title: "elsewhere" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "PUSH", title: "a release", deps: ["MCP-1"] }, ACTOR);
    await setNext(db, p.id, ["PUSH-1"], ACTOR);

    const { board } = await resumeProject(db, p.id);
    if (board.kind !== "full") throw new Error("expected a full board");
    expect(board.groups.next.map((tile) => [tile.ref, tile.members.map((m) => m.ref)])).toEqual([["PUSH-1", ["MCP-1"]]]);
    expect(board.items.map((item) => item.ref)).toEqual(["MCP-2"]);
    await close();
  });

  it("draws a Next entry's deps as its group, another project's included, and does not count them as held (PROJ-16)", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const other = await createProject(db, { key: "rev", name: "Reviewer", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: other.id, area: "ARCH", title: "a reviewer fix" }, ACTOR);
    for (let n = 0; n < FULL_BOARD_LIMIT + 1; n++) await createItem(db, { projectId: p.id, area: "MCP", title: `t${n}` }, ACTOR);
    await createItem(db, { projectId: p.id, area: "PUSH", title: "a release", deps: ["MCP-1", "MCP-2", "rev:ARCH-1", "gone:OPS-1"] }, ACTOR);
    await setStatus(db, { projectId: p.id, ref: "MCP-2", status: "done" }, ACTOR);
    await setNext(db, p.id, ["PUSH-1", "MCP-1"], ACTOR);

    const { board } = await resumeProject(db, p.id);
    if (board.kind !== "trimmed") throw new Error("expected a trimmed board");
    const [push] = board.groups.next;
    expect(push!.members.map((m) => [m.ref, m.item?.title ?? null])).toEqual([
      ["MCP-1", "t0"],
      ["rev:ARCH-1", "a reviewer fix"],
      // Its plan isn't loaded, so it has no status, and goes after every one that has.
      ["gone:OPS-1", null],
    ]);
    expect(push!.progress).toEqual({ done: 1, review: 0, inProgress: 0, total: 4 });
    expect(board.groups.hidden.map((h) => h.ref)).toEqual(["MCP-1"]);
    // 31 MCP items, one done and one drawn in the push; the push itself is drawn.
    expect(board.held.total).toBe(FULL_BOARD_LIMIT - 1);
    await close();
  });

  it("says an order was never recorded rather than falling back to a slice of the backlog (PROJ-8)", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    for (let n = 0; n < FULL_BOARD_LIMIT + 1; n++) await createItem(db, { projectId: p.id, area: "MCP", title: `t${n}` }, ACTOR);

    const { board } = await resumeProject(db, p.id);
    if (board.kind !== "trimmed") throw new Error("expected a trimmed board");
    expect(board.groups).toEqual({ next: [], hidden: [] });
    expect(board.held.total).toBe(FULL_BOARD_LIMIT + 1); // everything is held, and the reply has to say so
    await close();
  });

  it("carries the protocol in full and every other section by name only (CTX-4)", async () => {
    // The one asymmetry in the pack, and it is deliberate: `protocol` is read-every-session by design
    // (CTX-9), while the rest is reference material that was being paid for constantly and consulted
    // occasionally - 21kB of a 55kB pack when this was measured.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setSection(db, { projectId: p.id, heading: "Goals", content: "reach B1" }, ACTOR);
    await setSection(db, { projectId: p.id, heading: PROTOCOL_HEADING, content: "how to run a session" }, ACTOR);
    await setSection(db, { projectId: p.id, heading: "The storage model", content: "PGlite, rebuilt from YAML" }, ACTOR);

    const pack = await resumeProject(db, p.id);
    expect(pack.protocol).toEqual({ ref: "ABOUT-2", title: "Protocol: How to work on this project", content: "how to run a session" });
    // The protocol is not repeated here, and the rest are named by ref.
    expect(pack.contextItems.map((item) => `${item.ref} ${item.title}`)).toEqual(["ABOUT-1 Goals", "ABOUT-3 The storage model"]);
    expect(JSON.stringify(pack)).not.toContain("reach B1"); // no other section's content rides along
    await close();
  });

  it("indents a context item only under a listed ancestor, so one beneath open work is not drawn under a neighbour", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await createItem(db, { projectId: p.id, area: "MCP", title: "Tool surface", status: "context" }, ACTOR); // MCP-1
    await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR); // MCP-2, open
    await createItem(db, { projectId: p.id, parent: "MCP-2", title: "How the server boots", status: "context" }, ACTOR); // MCP-2.1
    await createItem(db, { projectId: p.id, parent: "MCP-1", title: "Naming", status: "context" }, ACTOR); // MCP-1.1
    await createItem(db, { projectId: p.id, parent: "MCP-1.1", title: "open sub-task" }, ACTOR); // MCP-1.1.1, open
    await createItem(db, { projectId: p.id, parent: "MCP-1.1.1", title: "Prefixes", status: "context" }, ACTOR); // MCP-1.1.1.1

    const pack = await resumeProject(db, p.id);
    expect(pack.contextItems.map((item) => [item.ref, item.depth])).toEqual([
      ["MCP-1", 0],
      ["MCP-1.1", 1],
      // Its parent is open, its grandparent listed: under MCP-1.1, one level down from it.
      ["MCP-1.1.1.1", 2],
      // Its parent MCP-2 is open, so it is top level rather than a child of MCP-1.1.1.1 above it.
      ["MCP-2.1", 0],
    ]);
    await close();
  });

  it("counts what it is holding back, so the reply can name it (CTX-4)", async () => {
    // Truncation is always announced. With comments dropped entirely and section bodies held, an agent that
    // does not know to look is the exact failure MCP-24 was filed about.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setSection(db, { projectId: p.id, heading: "Goals", content: "reach B1" }, ACTOR);
    const held = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    await addComment(db, { projectId: p.id, body: "one", itemId: held.id }, ACTOR);
    await addComment(db, { projectId: p.id, body: "two", itemId: held.id }, ACTOR);

    const pack = await resumeProject(db, p.id);
    expect(pack.held).toEqual({ sections: 1, comments: 2 });
    // Comments are not in the pack at all any more: they were 28kB of 55kB, chosen by recency alone, and
    // get_item already returns a ticket's own comments at the moment someone is looking at it.
    expect(JSON.stringify(pack)).not.toContain("one");
    await close();
  });

});

describe("comments", () => {
  it("appends a comment, attaches it to an item, and logs it", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const item = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    const comment = await addComment(db, { projectId: p.id, body: "reached for the conditional, could not say it", itemId: item.id }, ACTOR);

    expect(comment.itemId).toBe(item.id);
    expect(comment.audience).toBe("user"); // the default: a comment is for the human unless said otherwise
    const logged = await db.select().from(events).where(eq(events.entityId, comment.id));
    expect(logged.map((e) => e.kind)).toEqual(["created"]);
    await close();
  });

  it("refuses a comment over the cap, and names where the content should go instead (CTX-2)", async () => {
    // The measurement behind the cap: 64 of 64 comments ignored a description asking for "a sentence or two",
    // averaging 2.3kB. A softer signal will not beat a hard signal that was already disregarded, so the word
    // "comment" is backed by a refusal - and the refusal has to name a destination, or it loses the content
    // rather than relocating it.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    // Attached to a ticket, which is what earns the tight cap: the refusal names `edit_item`, so there has
    // to be a ticket for it to name.
    const item = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    const essay = "x".repeat(MAX_BODY + 1);

    await expect(addComment(db, { projectId: p.id, body: essay, itemId: item.id }, ACTOR)).rejects.toThrow(/edit_item/);
    await expect(addComment(db, { projectId: p.id, body: essay, itemId: item.id }, ACTOR)).rejects.toThrow(new RegExp(`${MAX_BODY}`));
    // **And offers nothing else.** The refusal ended "Otherwise, shorten it" for a fortnight, and what agents
    // observably did was shorten - a little at a time, until it fit - which is this cap's own thesis happening
    // to the cap: trimming costs one retry and `edit_item` costs a read and an edit, so naming both picks the
    // cheap one every time. One destination, or the escape hatch is the whole feature.
    await expect(addComment(db, { projectId: p.id, body: essay, itemId: item.id }, ACTOR)).rejects.toThrow(
      expect.objectContaining({ message: expect.not.stringMatching(/shorten|shorter|trim/i) as unknown as string }),
    );
    // Exactly at the cap is fine: the boundary is inclusive, so a comment written to the stated limit is not
    // refused for being the length it was told it could be.
    const atLimit = await addComment(db, { projectId: p.id, body: "x".repeat(MAX_BODY), itemId: item.id }, ACTOR);
    expect(atLimit.body).toHaveLength(MAX_BODY);
    await close();
  });

  it("tells 'any comment' from 'only the unattached ones' (CTX-15)", async () => {
    // These were the same value once: `null` meant "no filter", which reads as a filter. Nothing hit it
    // because the only caller passing null meant "any" - but "just the log" is a real query on a project
    // whose entries all hang off the project rather than a ticket, and it could not be written.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const item = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    await addComment(db, { projectId: p.id, body: "on the ticket", itemId: item.id }, ACTOR);
    await legacyProjectComment(db, p.id, "the daily log");

    expect((await listComments(db, { projectId: p.id })).map((c) => c.body)).toEqual(["the daily log", "on the ticket"]);
    expect((await listComments(db, { projectId: p.id, itemId: null })).map((c) => c.body)).toEqual(["the daily log"]);
    expect((await listComments(db, { projectId: p.id, itemId: item.id })).map((c) => c.body)).toEqual(["on the ticket"]);
    await close();
  });

  it("refuses a comment with no item, and names where the content belongs (CTX-15)", async () => {
    // The project this was found on kept a daily log entry attached to the project rather than to any
    // item - ~750 characters each, one per day. Those are measurements written as prose, and METRIC-2 built
    // the table and tools they belong in, so the destination now exists and the refusal can point at it.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const item = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);

    const refusal = addComment(db, { projectId: p.id, body: "Sleep: bed 11pm. Totals: 2,024 kcal." }, ACTOR);
    // Three destinations, not a bare no: CTX-2 learned from the cap that a refusal without one loses content
    // instead of relocating it. This refusal IS the migration trigger, since converting prose to readings
    // needs an agent reading each entry and there is no script to run.
    await expect(refusal).rejects.toThrow(/record_measurements/);
    await expect(refusal).rejects.toThrow(/context item/);

    // Length is checked second, so a 2kB daily log is told where it belongs rather than told to shorten it -
    // the wrong instruction, and the one that produced 64 essays last time.
    await expect(addComment(db, { projectId: p.id, body: "x".repeat(MAX_BODY + 400) }, ACTOR)).rejects.toThrow(/record_measurements/);
    // With an item it is an ordinary comment again, capped as ever.
    await expect(addComment(db, { projectId: p.id, body: "x".repeat(MAX_BODY + 400), itemId: item.id }, ACTOR)).rejects.toThrow(/edit_item/);
    await close();
  });

  it("still reads project-level comments that already exist, because nothing is destroyed (CTX-15)", async () => {
    // Unwritable, still readable. A plan file is committed history, so a year of a health tracker's entries
    // must not become unopenable over a rule that arrived after they were written - the same reasoning that
    // keeps MAX_BODY off the import path.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    // Inserted the way the importer does, which is the only route these can arrive by now.
    await db.insert(comments).values({ projectId: p.id, itemId: null, body: "Fri 14 Aug - Day 12.", audience: "user", actor: ACTOR });

    const unattached = await listComments(db, { projectId: p.id, itemId: null });
    expect(unattached.map((c) => c.body)).toEqual(["Fri 14 Aug - Day 12."]);
    await close();
  });

  it("applies the cap on edit too, or it is one edit_comment away from decorative", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const item = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    const comment = await addComment(db, { projectId: p.id, body: "short enough", itemId: item.id }, ACTOR);

    await expect(editComment(db, p.id, shortCommentId(comment.id), "x".repeat(MAX_BODY + 1), ACTOR)).rejects.toThrow(/edit_item/);
    // and the original is untouched by the refused edit
    expect((await listComments(db, { projectId: p.id }))[0]?.body).toBe("short enough");
    await close();
  });

  it("filters by item and by audience, newest first", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const item = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    const other = await createItem(db, { projectId: p.id, area: "MCP", title: "tools" }, ACTOR);
    await addComment(db, { projectId: p.id, body: "first", itemId: other.id }, ACTOR);
    await addComment(db, { projectId: p.id, body: "about the ticket", itemId: item.id }, ACTOR);
    await addComment(db, { projectId: p.id, body: "my own working comment", itemId: other.id, audience: "agent" }, ACTOR);

    expect((await listComments(db, { projectId: p.id })).map((n) => n.body)).toEqual(["my own working comment", "about the ticket", "first"]);
    expect((await listComments(db, { projectId: p.id, itemId: item.id })).map((n) => n.body)).toEqual(["about the ticket"]);
    expect((await listComments(db, { projectId: p.id, audience: "agent" })).map((n) => n.body)).toEqual(["my own working comment"]);
    await close();
  });

  it("rejects an empty comment and an unknown audience", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await expect(addComment(db, { projectId: p.id, body: "   " }, ACTOR)).rejects.toThrow(/needs a body/);
    // Cast: the point is to prove the runtime guard holds for a caller that is not type-checked (the MCP boundary).
    await expect(addComment(db, { projectId: p.id, body: "x", audience: "everyone" as never }, ACTOR)).rejects.toThrow(/unknown audience/);
    await close();
  });

  it("resolves a comment's ticket ref, which is what list_comments prints", async () => {
    // Comments left the context pack in CTX-4, so this is now about the listing rather than the pack: a
    // comment says which ticket it is about, and one attached to nothing says so.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const item = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    await addComment(db, { projectId: p.id, body: "struggled with ser vs estar", itemId: item.id }, ACTOR);
    await legacyProjectComment(db, p.id, "unattached thought");

    const rows = await listComments(db, { projectId: p.id });
    expect(rows.map((c) => [c.body, c.itemId])).toEqual([
      ["unattached thought", null],
      ["struggled with ser vs estar", item.id],
    ]);
    await close();
  });

  it("edits and deletes by short id, keeping both in the event log", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const target = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    const comment = await addComment(db, { projectId: p.id, body: "preterite is the priority", itemId: target.id }, ACTOR);
    const short = comment.id.slice(-8);

    const edited = await editComment(db, p.id, short, "present perfect first, then the preterite", ACTOR);
    expect(edited.body).toBe("present perfect first, then the preterite");
    expect(edited.createdAt).toBe(comment.createdAt); // an edit does not move when the thing was observed

    await deleteComment(db, p.id, short, ACTOR);
    expect(await listComments(db, { projectId: p.id })).toEqual([]);

    // Nothing is actually lost: correcting and removing are both recoverable from the log, which is what
    // makes offering them safe at all.
    const logged = await db.select().from(events).where(eq(events.entityId, comment.id));
    expect(logged.map((e) => e.kind)).toEqual(["created", "updated", "deleted"]);
    expect(logged.at(-1)?.before).toContain("present perfect first");
    await close();
  });

  it("gives comments written back-to-back distinct short ids", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    // The regression this guards: short ids are the *tail* of the uuid, because UUIDv7 leads with a
    // millisecond timestamp. Taking the head made every comment written in the same second ambiguous, which an
    // end-to-end probe caught only because two comments a second apart both answered to `019fa928`.
    const ids = [];
    const subject = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    for (const body of ["one", "two", "three", "four", "five"]) ids.push(shortCommentId((await addComment(db, { projectId: p.id, body, itemId: subject.id }, ACTOR)).id));
    expect(new Set(ids).size).toBe(ids.length);
    await close();
  });

  it("refuses an ambiguous or too-short comment id rather than guessing", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    const subject = await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    const comment = await addComment(db, { projectId: p.id, body: "one", itemId: subject.id }, ACTOR);
    // Two ids crafted to share a tail, so the ambiguity branch is genuinely exercised rather than assumed.
    for (const id of ["aaaaaaaa-0000-7000-8000-ffffffffffff", "bbbbbbbb-0000-7000-8000-ffffffffffff"]) {
      await db.insert(comments).values({ id, projectId: p.id, body: `crafted ${id}`, audience: "user", actor: ACTOR });
    }

    await expect(editComment(db, p.id, "abc", "x", ACTOR)).rejects.toThrow(/too short/);
    await expect(deleteComment(db, p.id, "0".repeat(8), ACTOR)).rejects.toThrow(/no comment with id ending/);
    await expect(deleteComment(db, p.id, "ffffffff", ACTOR)).rejects.toThrow(/matches more than one/);
    // A full id always resolves, so the same call path serves both the printed short form and a whole uuid.
    expect((await editComment(db, p.id, comment.id, "two", ACTOR)).id).toBe(comment.id);
    await close();
  });
});
