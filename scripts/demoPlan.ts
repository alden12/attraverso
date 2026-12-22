/**
 * Builds the demo plan the README's screenshots show (`DIST-8.1`): `docs/demo/lair.yaml`, a mad scientist's plan
 * for world domination, and `docs/demo/plants.yaml`, the same scientist's carnivorous plants.
 *
 *   yarn workspace attraverso demo-plan
 *
 * Made up, so a screenshot shows no one's real work: this repo's own plan is private (`DIST-3`), and the shots go in
 * the public README. It is written through the domain layer, as the e2e fixture is (`e2e/fixture/build.ts`), so it is
 * a file the tools could have written, with real refs and valid dependencies, and it can be rebuilt rather than
 * hand-edited. Not named `attraverso.yaml`, so the server's discovery never mistakes it for a plan to load.
 *
 * It has what each shot needs: areas with names, nested items, a web of dependencies, every status, a Next list, one
 * item with a long body and sourced claims for the board's pane (`DOOM-1.3`), and a second project, so the picker and
 * the calendar's legend show more than one. **Its dates are fixed**, spread over the month before `TODAY`, so the
 * calendar has a month of changes to show and a rebuild dates nothing differently; the screenshot script freezes the
 * browser's clock to the newest of them. **So are its ids** (`pinIds`), so a rebuild with nothing changed rewrites
 * nothing, and a change to one item is a diff of that item.
 */
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInMemoryDb } from "../src/db/memory";
import { parse } from "yaml";
import { areas as areaRows, items, projects, sourceReferences } from "../src/db/schema";
import { setArea } from "../src/domain/areas";
import { createItem, editItem, setStatus } from "../src/domain/items";
import { setNext } from "../src/domain/next";
import { createProject, setDirection, type OwnedProject } from "../src/domain/projects";
import type { SourcesInput } from "../src/domain/references";
import { ensureUser, LOCAL_IDENTITY } from "../src/domain/users";
import { saveStore } from "../src/serialise/store";

const ACTOR = "demo";
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "demo");

/** The demo's today: every change is dated in the month before it. */
const TODAY = "2026-11-20";
const DAY = 24 * 60 * 60 * 1000;
/** A time on the day `daysAgo` before `TODAY`, at an hour that varies by item so a day's changes don't all tie. */
const dated = (daysAgo: number, hour: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) - daysAgo * DAY + hour * 60 * 60 * 1000).toISOString();

interface DemoItem {
  ref: string;
  title: string;
  status?: "done" | "review" | "in-progress" | "to-do" | "planning" | "context";
  body?: string;
  deps?: string[];
  sources?: SourcesInput;
  start?: string;
  due?: string;
  /** Days before `TODAY` it last changed; it was created a fortnight before that. */
  changed: number;
}

const { db, close } = await createInMemoryDb();
const { id: ownerId } = await ensureUser(db, LOCAL_IDENTITY);

async function build(project: OwnedProject, areas: { key: string; name: string; description: string }[], list: DemoItem[], next: string[]) {
  for (const area of areas) await setArea(db, project.id, area, ACTOR);
  // In ref order, so a parent exists before its children; refs are given, so the order can't renumber anything.
  // Dependencies after every item exists, since one may name an item listed later.
  for (const { ref, title, body, sources, start, due } of list) {
    await createItem(db, { projectId: project.id, ref, title, body, sources, start, due }, ACTOR);
  }
  for (const { ref, deps } of list) if (deps !== undefined) await editItem(db, { projectId: project.id, ref, deps }, ACTOR);
  for (const { ref, status } of list) if (status !== undefined) await setStatus(db, { projectId: project.id, ref, status }, ACTOR);
  await setNext(db, project.id, next, ACTOR);
  // The dates the calendar draws, fixed rather than whenever the build ran.
  for (const [index, { ref, status, changed }] of list.entries()) {
    const updatedAt = dated(changed, 9 + (index % 9));
    await db
      .update(items)
      .set({ createdAt: dated(changed + 14, 9), updatedAt, closedAt: status === "done" ? updatedAt : null })
      .where(and(eq(items.projectId, project.id), eq(items.ref, ref)));
  }
  await db.update(projects).set({ createdAt: dated(60, 9), updatedAt: dated(0, 9) }).where(eq(projects.id, project.id));
  // The rest of what the build stamped with the real clock: the areas, and when each source was cited.
  await db.update(areaRows).set({ createdAt: dated(60, 9) }).where(eq(areaRows.projectId, project.id));
  await db.update(sourceReferences).set({ recordedAt: dated(0, 9) }).where(eq(sourceReferences.projectId, project.id));
}

/**
 * An id the same on every build: UUIDv7-shaped, its time from the row's own date (so ids still sort by creation, as
 * real ones do) and the rest from a hash of where the row sits (`lair/items/DOOM-1.3`), which a rebuild reproduces.
 */
function pinnedId(path: string, at: string): string {
  const time = Date.parse(at).toString(16).padStart(12, "0");
  const hash = createHash("sha256").update(path).digest("hex");
  const variant = (8 | (Number.parseInt(hash[3]!, 16) & 3)).toString(16);
  return `${time.slice(0, 8)}-${time.slice(8, 12)}-7${hash.slice(0, 3)}-${variant}${hash.slice(4, 7)}-${hash.slice(7, 19)}`;
}

/**
 * Swap the random ids the build minted for pinned ones, in the written files. Done on the text rather than in the
 * database, where an id is a key other rows point at; each id is swapped for every occurrence, so the files still
 * agree with each other. A row's place is its ref or key where it has one, so adding an item renames no other.
 */
function pinIds(files: string[]): void {
  const ids = new Map<string, string>();
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) node.forEach((child, index) => walk(child, `${path}/${placeOf(child) ?? index}`));
    else if (typeof node === "object" && node !== null) {
      const row = node as Record<string, unknown>;
      if (typeof row.id === "string" && !ids.has(row.id)) {
        const at = [row.created_at, row.at].find((value) => typeof value === "string") ?? `${TODAY}T00:00:00.000Z`;
        ids.set(row.id, pinnedId(path, at as string));
      }
      for (const [key, value] of Object.entries(row)) walk(value, `${path}/${key}`);
    }
  };
  const placeOf = (node: unknown): string | undefined => {
    if (typeof node !== "object" || node === null) return undefined;
    const row = node as Record<string, unknown>;
    return [row.ref, row.key].find((value): value is string => typeof value === "string");
  };
  const texts = files.map((file) => readFileSync(file, "utf8"));
  texts.forEach((text, index) => walk(parse(text), files[index]!.slice(out.length)));
  files.forEach((file, index) => {
    let text = texts[index]!;
    for (const [random, pinned] of ids) text = text.replaceAll(random, pinned);
    writeFileSync(file, text);
  });
}

const lair = await createProject(db, { key: "lair", name: "Supervillain World Domination Plan", type: "software", ownerId }, ACTOR);
await setDirection(
  db,
  lair.id,
  "Take over the world by spring. Step one, the lair. Step two, the death ray. Step three, the world. Step four, a nice cup of tea.",
  ACTOR,
);
await build(
  lair,
  [
    { key: "LAIR", name: "Volcano Lair", description: "The base of operations: dormant, not extinct, and almost finished." },
    { key: "DOOM", name: "Doomsday Device", description: "The death ray and its backups. Mostly the backups." },
    { key: "MIN", name: "Minions", description: "Hiring, jumpsuits, training and the union." },
    { key: "FUND", name: "Funding", description: "Villainy is not cheap. The moon ransom should cover it." },
    { key: "MONO", name: "Monologue", description: "What gets said to the world, and to the hero, at length." },
    { key: "ESC", name: "Escape Routes", description: "For when the hero turns up, which they always do." },
    { key: "ABOUT", name: "About", description: "How things work round here." },
  ],
  [
    {
      ref: "ABOUT-1",
      title: "Rules for minions",
      status: "context",
      body: "1. No pulling faces on camera.\n2. The self-destruct button is not a light switch.\n3. Gerald is not to be fed anything with fingers.",
      changed: 26,
    },
    { ref: "LAIR-1", title: "Buy a dormant volcano", status: "done", body: "Dormant, not extinct: extinct ones come with a heritage listing.", changed: 30 },
    { ref: "LAIR-2", title: "The moat", status: "in-progress", body: "Lava, ideally. Water as a fallback, which is less menacing but easier to fill.", changed: 6 },
    { ref: "LAIR-2.1", title: "Dig the moat", status: "done", changed: 12 },
    { ref: "LAIR-2.2", title: "Fill the moat with lava", status: "to-do", deps: ["LAIR-2.1"], changed: 3 },
    { ref: "LAIR-2.3", title: "Sharks, or eels if sharks are over budget", status: "planning", deps: ["FUND-2"], changed: 9 },
    {
      ref: "LAIR-3",
      title: "Self-destruct button",
      status: "done",
      body: "Clearly labelled, and guarded by a second button labelled \"Are you sure?\"",
      changed: 22,
    },
    { ref: "LAIR-4", title: "Move the self-destruct button away from the light switch", status: "in-progress", deps: ["LAIR-3"], changed: 1 },
    { ref: "LAIR-5", title: "Secret entrance behind the bookcase", status: "review", changed: 4 },
    { ref: "LAIR-6", title: "Wi-Fi that reaches the inner sanctum", status: "to-do", changed: 8 },
    { ref: "LAIR-7", title: "Hollow out the observation dome", status: "to-do", deps: ["LAIR-1"], changed: 11 },
    { ref: "LAIR-8", title: "Dramatic lighting for the lab", status: "planning", deps: ["plants:GH-2"], body: "Share the greenhouse's grow lights. Purple is menacing and the sundews like it.", changed: 7 },

    {
      ref: "DOOM-1",
      title: "The death ray",
      status: "in-progress",
      body: "The centrepiece. Everything else in this area is a backup for when it doesn't work.",
      changed: 2,
    },
    { ref: "DOOM-1.1", title: "Steal a fusion core", status: "done", deps: ["MIN-3"], changed: 18 },
    { ref: "DOOM-1.2", title: "Stop it overheating", status: "in-progress", deps: ["DOOM-1.1"], body: "Currently cooled by a minion with a fan.", changed: 2 },
    {
      ref: "DOOM-1.3",
      title: "Stop the death ray aiming at the lair",
      status: "to-do",
      deps: ["DOOM-1.2"],
      body: [
        "Every test fire so far has swung round to point at the lair [ref aim1]. The targeting takes north to be wherever",
        "the lair's flagpole points, and the flagpole is on a swivel.",
        "",
        "- **Weld the flagpole.** Cheapest. Minion #4 says it ruins the look.",
        "- **Aim by GPS**, which needs Wi-Fi in the inner sanctum (`LAIR-6`).",
        "- **Aim by hand**, which needs someone to stand beside a death ray. No volunteers yet [ref vol1].",
        "",
        "Until then, test fires point at the moon, which has not commented.",
      ].join("\n"),
      sources: {
        aim1: { source: "test", detail: "./fire_ray.sh --target=moon --dry-run" },
        vol1: { source: "user", detail: "Absolutely not. (every minion, asked one at a time)" },
      },
      changed: 0,
    },
    { ref: "DOOM-1.4", title: "Mount the death ray on the dome", status: "to-do", deps: ["LAIR-7", "DOOM-1.3"], changed: 10 },
    { ref: "DOOM-2", title: "Melt the polar caps", status: "planning", deps: ["DOOM-1", "FUND-3"], changed: 15 },
    { ref: "DOOM-3", title: "Weather machine", status: "planning", body: "For the days when the death ray is in for repairs.", changed: 19 },
    { ref: "DOOM-3.1", title: "Make it rain on the inventors' convention", status: "to-do", changed: 19 },
    { ref: "DOOM-3.2", title: "Work out which way is up on the cloud seeder", status: "to-do", changed: 13 },
    { ref: "DOOM-4", title: "Giant robot (backup plan)", status: "to-do", changed: 5 },
    { ref: "DOOM-4.1", title: "Left leg", status: "done", changed: 14 },
    { ref: "DOOM-4.2", title: "Right leg", status: "to-do", deps: ["DOOM-4.1"], changed: 5 },
    { ref: "DOOM-4.3", title: "Arms, or at least one arm", status: "planning", changed: 5 },
    { ref: "DOOM-5", title: "Test fire at the moon", status: "to-do", deps: ["DOOM-1.3"], changed: 3 },
    { ref: "DOOM-6", title: "Mind-control hats", status: "done", body: "Recalled: they only work on cats.", changed: 25 },

    { ref: "MIN-1", title: "Hire minions", status: "done", changed: 29 },
    { ref: "MIN-2", title: "Matching jumpsuits", status: "done", changed: 27 },
    { ref: "MIN-3", title: "A heist crew for the fusion core", status: "done", changed: 21 },
    { ref: "MIN-4", title: "Fire minion #4 (again)", status: "to-do", body: "Rehired twice. Knows where the spare keys are.", changed: 1 },
    { ref: "MIN-5", title: "Union negotiations", status: "in-progress", body: "They want dental, and a window.", changed: 2 },
    { ref: "MIN-6", title: "Stop the minions pulling stupid faces on camera", status: "to-do", deps: ["MONO-4"], changed: 6 },
    { ref: "MIN-7", title: "Henchman training", status: "in-progress", changed: 8 },
    { ref: "MIN-7.1", title: "Menacing stares", status: "done", changed: 16 },
    { ref: "MIN-7.2", title: "Evil laugh, in unison", status: "to-do", deps: ["MIN-7.1"], changed: 8 },
    { ref: "MIN-7.3", title: "Not tripping over the cables", status: "review", changed: 4 },
    { ref: "MIN-8", title: "Recruit a scientist who can do maths", status: "planning", deps: ["FUND-2"], changed: 12 },

    { ref: "FUND-1", title: "Ransom the moon", status: "planning", deps: ["DOOM-5"], changed: 3 },
    { ref: "FUND-2", title: "Win the lottery (rigged)", status: "in-progress", changed: 7 },
    { ref: "FUND-3", title: "Pitch deck: \"Disruptive Climate Solutions\"", status: "to-do", changed: 9 },
    { ref: "FUND-4", title: "Cut costs: candles in the corridors", status: "done", changed: 23 },
    { ref: "FUND-5", title: "File the tax return (even villains do)", status: "to-do", due: "2026-12-31", changed: 17 },
    { ref: "FUND-6", title: "Merch: \"I survived the death ray\" T-shirts", status: "planning", deps: ["DOOM-5"], changed: 10 },

    { ref: "MONO-1", title: "Write the monologue", status: "done", changed: 28 },
    { ref: "MONO-2", title: "Cut the monologue to under forty minutes", status: "in-progress", deps: ["MONO-1"], changed: 1 },
    { ref: "MONO-3", title: "Rehearse the monologue", status: "to-do", deps: ["MONO-2"], changed: 4 },
    { ref: "MONO-4", title: "Hijack every TV broadcast at once", status: "to-do", deps: ["LAIR-6"], changed: 11 },
    { ref: "MONO-5", title: "A chair that swivels dramatically", status: "done", changed: 20 },
    { ref: "MONO-6", title: "A cat to stroke while monologuing", status: "review", body: "Not one Gerald can reach.", changed: 5 },

    { ref: "ESC-1", title: "Escape pod", status: "done", changed: 24 },
    { ref: "ESC-2", title: "An escape pod that can't be steered into the lava", status: "to-do", deps: ["ESC-1", "LAIR-2.2"], changed: 6 },
    { ref: "ESC-3", title: "Fake moustache", status: "done", changed: 17 },
    { ref: "ESC-4", title: "A tunnel to the nearest airport", status: "planning", changed: 13 },
    { ref: "ESC-5", title: "Practise saying \"You haven't seen the last of me!\"", status: "to-do", deps: ["MONO-3"], changed: 2 },
  ],
  ["DOOM-1.3", "LAIR-2.2", "MONO-3", "MIN-4", "FUND-3", "LAIR-4", "DOOM-5", "ESC-2", "MIN-5"],
);

const plants = await createProject(db, { key: "plants", name: "Gerald and Friends", type: "plants", ownerId }, ACTOR);
await setDirection(db, plants.id, "Keep the carnivorous plants alive, fed, and away from the minions.", ACTOR);
await build(
  plants,
  [
    { key: "GER", name: "Gerald", description: "A Venus flytrap. Large. Hums at night." },
    { key: "GH", name: "Greenhouse", description: "Warm, humid, and on the far side of the moat." },
    { key: "PIT", name: "Pitchers", description: "Pitcher plants, which mostly look after themselves." },
    { key: "SUN", name: "Sundews", description: "Sticky, sparkly, and growing from seed." },
  ],
  [
    { ref: "GER-1", title: "Feed Gerald", status: "to-do", body: "Once a week. Flies, not minions.", due: "2026-11-21", changed: 0 },
    { ref: "GER-2", title: "Stop the minions feeding Gerald", status: "done", changed: 15 },
    { ref: "GER-3", title: "Repot Gerald: he's outgrown the pot again", status: "to-do", deps: ["GH-1"], start: "2026-11-23", due: "2026-11-27", changed: 4 },
    { ref: "GER-4", title: "Find out why Gerald hums at night", status: "planning", changed: 9 },
    { ref: "GH-1", title: "Build the greenhouse", status: "done", changed: 26 },
    { ref: "GH-2", title: "Grow lights", status: "in-progress", deps: ["GH-1"], changed: 3 },
    { ref: "GH-3", title: "Keep the humidity above 60%", status: "to-do", deps: ["GH-1"], changed: 7 },
    { ref: "GH-4", title: "A rainwater butt (tap water upsets them)", status: "to-do", changed: 12 },
    { ref: "PIT-1", title: "Top up the pitchers", status: "to-do", due: "2026-11-24", changed: 2 },
    { ref: "PIT-2", title: "Divide the big pitcher plant", status: "planning", deps: ["GH-3"], changed: 10 },
    { ref: "SUN-1", title: "Sow the sundew seeds", status: "done", changed: 20 },
    { ref: "SUN-2", title: "Prick out the seedlings", status: "in-progress", deps: ["SUN-1"], changed: 5 },
  ],
  ["GER-1", "PIT-1", "GER-3", "GH-2"],
);

mkdirSync(out, { recursive: true });
await saveStore(db, join(out, "lair.yaml"), new Set([lair.id]));
await saveStore(db, join(out, "plants.yaml"), new Set([plants.id]));
await close();
pinIds(["lair.yaml", "plants.yaml", join(".attraverso", "references.yaml")].map((name) => join(out, name)));
console.log("wrote docs/demo/lair.yaml and docs/demo/plants.yaml");
