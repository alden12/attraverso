/** `get_item`'s links (`CTX-18.1`): what an item depends on or mentions, and what depends on or mentions it. */
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { freshDb } from "../db/testing";
import { items, users } from "../db/schema";
import type { Database } from "../db/client";
import { createProject } from "./projects";
import { createItem, deleteItem, getItem } from "./items";
import { addComment } from "./comments";
import { itemLinks } from "./links";
import { mentionedRefs } from "./rename";
import type { OwnedProject } from "./owned";

const ACTOR = "test";

async function linksOf(db: Database, ownerId: string, project: OwnedProject, ref: string, shown?: number) {
  const item = (await getItem(db, project.id, ref))!;
  const links = await itemLinks(db, ownerId, project, item, shown);
  return {
    out: links.out.map((link) => `${link.ref} ${link.how.join("+")}`),
    in: links.in.map((link) => `${link.ref} ${link.how.join("+")}`),
    moreOut: links.moreOut,
    moreIn: links.moreIn,
  };
}

describe("mentionedRefs", () => {
  it("finds refs by rename's boundaries, and a key prefix as naming a project", () => {
    // XMCP-3 is a ref of its own, not MCP-3 inside it; MCP-3x is neither.
    expect(mentionedRefs("See MCP-3, MCP-3.1 and pr-reviewer:FLOW-49; XMCP-3 and MCP-3x.")).toEqual([
      { project: null, ref: "MCP-3" },
      { project: null, ref: "MCP-3.1" },
      { project: "pr-reviewer", ref: "FLOW-49" },
      { project: null, ref: "XMCP-3" },
    ]);
  });
});

describe("itemLinks", () => {
  it("links forward to what it depends on and mentions, only where an item has that ref", async () => {
    const { db, ownerId } = await freshDb();
    const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "DATA", title: "schema" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "DATA", title: "migrations" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "MCP", title: "server", deps: ["DATA-1"], body: "Uses DATA-1 and DATA-2, dates in ISO-8601, itself MCP-1." }, ACTOR);
    expect(await linksOf(db, ownerId, apm, "MCP-1")).toMatchObject({ out: expect.arrayContaining(["DATA-1 depends on+mentions", "DATA-2 mentions"]) });
    expect((await linksOf(db, ownerId, apm, "MCP-1")).out).toHaveLength(2);
  });

  it("links back from dependents, mentions in items and comments, and other projects naming it by key", async () => {
    const { db, ownerId } = await freshDb();
    const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
    const reviewer = await createProject(db, { key: "pr-reviewer", name: "Reviewer", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "CTX", title: "memory" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "CTX", title: "links", deps: ["CTX-1"] }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "LOG", title: "Memory design", body: "CTX-1, CTX-2" }, ACTOR);
    // Ref-shaped near misses: a longer ref, a sub-item, the same ref in another project.
    await createItem(db, { projectId: apm.id, area: "DOC", title: "unrelated", body: "CTX-11 and CTX-1.1 and other:CTX-1" }, ACTOR);
    const view = await createItem(db, { projectId: reviewer.id, area: "VIEW", title: "uses it", body: "Needs apm:CTX-1." }, ACTOR);
    await addComment(db, { projectId: reviewer.id, itemId: view.id, body: "Also CTX-1 here means the reviewer's own, not apm's." }, ACTOR);
    await addComment(db, { projectId: apm.id, itemId: (await getItem(db, apm.id, "DOC-1"))!.id, body: "Blocked on CTX-1." }, ACTOR);

    const links = await linksOf(db, ownerId, apm, "CTX-1");
    // A comment's mention is its item's, so DOC-1 links in through its comment.
    expect(links.in.sort()).toEqual(["CTX-2 depends on", "DOC-1 mentions", "LOG-1 mentions", "pr-reviewer:VIEW-1 mentions"]);
  });

  it("links back only from the owner's projects, though another person's has the same key", async () => {
    const { db, ownerId } = await freshDb();
    const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "A", title: "one" }, ACTOR);
    const [stranger] = await db.insert(users).values({ issuer: "test", subject: "stranger" }).returning();
    const theirs = await createProject(db, { key: "theirs", name: "Theirs", type: "software", ownerId: stranger!.id }, ACTOR);
    await createItem(db, { projectId: theirs.id, area: "B", title: "names apm:A-1" }, ACTOR);
    expect((await linksOf(db, ownerId, apm, "A-1")).in).toEqual([]);
  });

  it("leaves deleted items out both ways", async () => {
    const { db, ownerId } = await freshDb();
    const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "A", title: "one" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "A", title: "two", body: "A-1" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "A", title: "three", body: "A-1" }, ACTOR);
    await deleteItem(db, { projectId: apm.id, ref: "A-3" }, ACTOR);
    expect((await linksOf(db, ownerId, apm, "A-1")).in).toEqual(["A-2 mentions"]);
  });

  it("puts the newest first, and counts what the cap leaves out", async () => {
    const { db, ownerId } = await freshDb();
    const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "A", title: "target" }, ACTOR);
    for (let n = 1; n <= 5; n++) await createItem(db, { projectId: apm.id, area: "LOG", title: `session ${n}`, body: "A-1" }, ACTOR);
    for (let n = 1; n <= 5; n++)
      await db
        .update(items)
        .set({ updatedAt: `2026-12-0${n}T00:00:00.000Z` })
        .where(and(eq(items.projectId, apm.id), eq(items.ref, `LOG-${n}`)));
    expect(await linksOf(db, ownerId, apm, "A-1", 3)).toEqual({ out: [], in: ["LOG-5 mentions", "LOG-4 mentions", "LOG-3 mentions"], moreOut: 0, moreIn: 2 });
  });

  it("follows a dependency on another project's item both ways, and never doubles one inside a project", async () => {
    const { db, ownerId } = await freshDb();
    const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
    const cloud = await createProject(db, { key: "apm-cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: cloud.id, area: "OPS", title: "auth" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "MCP", title: "server" }, ACTOR);
    // A scoped edge and a mention of the same item: one link naming both.
    await createItem(db, { projectId: apm.id, area: "MCP", title: "hosted", deps: ["apm-cloud:OPS-1", "MCP-1"], body: "Needs apm-cloud:OPS-1." }, ACTOR);
    // A scoped edge naming its own project resolves to the same item as a plain one.
    await createItem(db, { projectId: apm.id, area: "MCP", title: "also", deps: ["apm:MCP-1"] }, ACTOR);

    expect((await linksOf(db, ownerId, apm, "MCP-2")).out.sort()).toEqual(["MCP-1 depends on", "apm-cloud:OPS-1 depends on+mentions"]);
    expect((await linksOf(db, ownerId, cloud, "OPS-1")).in).toEqual(["apm:MCP-2 depends on+mentions"]);
    expect((await linksOf(db, ownerId, apm, "MCP-1")).in.sort()).toEqual(["MCP-2 depends on", "MCP-3 depends on"]);
  });

  it("does not count an item's own comments as linking to it", async () => {
    const { db, ownerId } = await freshDb();
    const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
    const one = await createItem(db, { projectId: apm.id, area: "A", title: "one" }, ACTOR);
    await addComment(db, { projectId: apm.id, itemId: one.id, body: "A-1 is stuck." }, ACTOR);
    expect((await linksOf(db, ownerId, apm, "A-1")).in).toEqual([]);
  });
});
