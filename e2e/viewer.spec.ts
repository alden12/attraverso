import type { Page } from "@playwright/test";
import { expect, test } from "./console";
import { answerItemsFromServedStore } from "./stubbedStore";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

// A test's stubbed plan answers its own items' prose too (`stubbedStore.ts`).
test.beforeEach(({ page }) => answerItemsFromServedStore(page));

// Assert against the same source the viewer renders, so these numbers never drift from the store. That source
// is the fixture in e2e/fixture/ (built by its build.ts), not this repo's own plan: the plan is private and lives
// outside the package (DIST-3), and the open core's suite has to run in a checkout that has never seen it.
interface StoreItem {
  ref: string;
  area: string;
  status: string;
  deps?: string[];
  title: string;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string;
}
const project = (
  parse(readFileSync(new URL("./fixture/demo.yaml", import.meta.url), "utf8")) as {
    projects: { name: string; items: StoreItem[]; next?: string[] }[];
  }
).projects[0]!;
// Soft-deleted items are excluded, because the viewer is served `asPlan` and never sees them (VIEW-15). The
// file keeps them - it is the durable copy, and `deleted_at` has to round-trip - so counting the file's items
// raw asserted a number the page can never show. It went unnoticed until the first ticket was deleted.
const items = project.items.filter((item) => item.deleted_at === undefined);
const areas = [...new Set(items.map((item) => item.area))];
// Dependencies naming another project (`PROJ-11`). Derived from the file rather than hardcoded, so the
// assertions hold as the split moves more items across.
const foreign = [...new Set(items.flatMap((item) => (item.deps ?? []).filter((dep) => dep.includes(":"))))];
const foreignProjects = [...new Set(foreign.map((dep) => dep.split(":")[0]!))];

/** The gear that opens the settings (VIEW-73): the right-hand pane on a wide screen, a dialog on a phone. */
const SETTINGS = '.toolbtn[aria-label="Settings"]';

/**
 * Close the settings as a person would: the pane's close button on a wide screen, as every pane closes, and Escape
 * for the phone's dialog, whose backdrop would otherwise catch the next click meant for the graph or the calendar.
 */
async function closeSettings(page: Page): Promise<void> {
  const pane = page.locator('aside.detail[aria-label="Settings"]');
  if ((await pane.count()) > 0) await pane.getByRole("button", { name: "Close" }).click();
  else await page.keyboard.press("Escape");
}

/** Toggle chips in the settings (VIEW-37), where the filters and layout controls live, then close them. */
async function settings(page: Page, ...chips: string[]): Promise<void> {
  await page.locator(SETTINGS).click();
  // An area's chip zooms to it in the graph (VIEW-36), and its eye beside it is the toggle, so that is clicked where
  // there is one; a status or a calendar's area chip is the toggle itself.
  for (const chip of chips) {
    const eye = page.locator(".settings").getByRole("button", { name: new RegExp(`^(Hide|Show) ${chip}$`) });
    await ((await eye.count()) > 0 ? eye : page.locator(".settings .chip", { hasText: chip }).first()).click();
  }
  await closeSettings(page);
  await expect(page.locator(".settings")).toHaveCount(0);
}

/** Every drawn card's position by its id, as a single read. */
const read = (page: Page) =>
  page.locator(".react-flow__node:visible").evaluateAll((nodes) =>
    Object.fromEntries(nodes.map((node) => [node.getAttribute("data-id"), (node as HTMLElement).style.transform])),
  );
/** The positions once the layout has stopped moving: the first frame can land before it settles, and under a
 * loaded runner a read taken then compares a half-drawn map. */
const transforms = async (page: Page) => {
  let previous = await read(page);
  for (let attempt = 0; attempt < 20; attempt++) {
    await page.waitForTimeout(100);
    const current = await read(page);
    if (JSON.stringify(current) === JSON.stringify(previous)) return current;
    previous = current;
  }
  return previous;
};

/** Drag a card well away from where the layout put it, in move mode, and return where it settled. */
const dragAway = async (page: Page, id: string) => {
  await page.getByRole("button", { name: "Move", exact: true }).click();
  const card = page.locator(`.react-flow__node[data-id="${id}"]`);
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 400, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  return (await transforms(page))[id];
};

/** Zoom out by the controls' button until the map reads as far (`data-far`), and fail with a message if it never
 * does: an unbounded loop would only time the test out, naming nothing. */
const zoomOutUntilFar = async (page: Page) => {
  const far = () => page.evaluate(() => document.querySelector<HTMLElement>(".react-flow")?.dataset.far);
  for (let click = 0; click < 30 && (await far()) !== "true"; click++) await page.locator(".react-flow__controls-zoomout").click();
  expect(await far(), "zoomed out 30 times without the map turning far").toBe("true");
};

/** Tick nested plans onto the graph through the stored ticks and reload, as a person's earlier tick would be. */
const showNested = async (page: Page, ...keys: string[]) => {
  await page.evaluate((shown) => window.localStorage.setItem("attraverso:nested-shown", JSON.stringify(shown)), keys);
  await page.reload();
};

/** A nested plan's far-out title, its width and the room its box leaves it: the box less the title's inset either
 * side, read from its computed `left` so the test follows the stylesheet's one `--inset`. */
const nestedTitleFit = (page: Page) =>
  page.locator(".area-box__project").evaluate((label: HTMLElement) => ({
    label: label.offsetWidth,
    room: label.parentElement!.offsetWidth - 2 * parseFloat(getComputedStyle(label).left),
  }));

test.describe("the served store", () => {
  test.beforeEach(async ({ page }) => {
    // The manual layout persists in localStorage, so a stale drag from a previous run could otherwise move
    // nodes out of view and make a screenshot meaningless.
    await page.addInitScript(() => window.localStorage.clear());
    // Named, not "/": the dev server serves two store files here (`demo.yaml` and `other.yaml`, as a
    // split plan would be since `IMP-17`), so the bare root correctly shows the project picker instead of a
    // graph. `#demo` is the project this suite is about.
    await page.goto("/#demo");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    // This suite is about the whole plan, which is what shows by default, done included (`VIEW-79.1`).
    await page.locator(SETTINGS).click();
    await expect(page.locator(".settings__note")).toHaveText("Everything shown");
    await closeSettings(page);
  });

  test("shows finished work by default, hides it when asked, and says so in the settings (VIEW-79.1)", async ({ page }) => {
    await settings(page, "done");
    const done = items.filter((item) => item.status === "done").length;
    expect(done).toBeGreaterThan(0); // the fixture has finished work in it; guard the guard
    await page.locator(SETTINGS).click();
    await expect(page.locator(".settings__note")).toHaveText(`${done} hidden by these filters`);
  });

  test("renders every area and item from the store", async ({ page }) => {
    // The title is the served project's own name now, not a hardcoded string: the viewer renders whichever
    // store `/api/store` hands it (VIEW-11), so this asserts it picked up the right one.
    await expect(page.locator(".project-fab")).toContainText(project.name);
    // Which plan file this is lives at the top of the view dialog, with the project's name.
    await page.locator(SETTINGS).click();
    // Relative to the repo root (VIEW-48), which is `packages/core/...` here and `e2e/...` in the public repo.
    await expect(page.locator(".settings__head")).toHaveText(new RegExp(`^${project.name} - (.+/)?e2e/fixture/demo\\.yaml$`));
    await closeSettings(page);
    // Two projects are served, so the switcher is present and offers both (VIEW-4).
    await expect(page.locator(".project-fab")).toBeVisible();
    await page.locator(".project-fab").click();
    await expect(page.locator(".project-menu__project")).toHaveCount(2);
    await page.keyboard.press("Escape");

    // This plan's own areas only: a foreign-project box is the same frame and would otherwise inflate the
    // count by one per project pointed at (`PROJ-11`).
    await expect(page.locator('.area-box:not([data-foreign="true"])')).toHaveCount(areas.length);
    // Leaf cards plus parent boxes account for every item; no marker may be silently dropped.
    const leaves = await page.locator(".item-node").count();
    const parents = await page.locator(".ticket-box").count();
    expect(leaves + parents).toBe(items.length);
  });

  test("draws a placeholder for every dependency that names another project (PROJ-11)", async ({ page }) => {
    // The items themselves live in `other.yaml` and the viewer renders one project at a time, so there is
    // nothing here to draw an edge to. Each foreign ref gets a chip in a box named after its project.
    expect(foreign.length).toBeGreaterThan(0); // the fixture has cross-store edges in it; guard the guard
    await expect(page.locator('.area-box[data-foreign="true"]')).toHaveCount(foreignProjects.length);
    await expect(page.locator(".ghost-node")).toHaveCount(foreign.length);

    for (const project of foreignProjects) {
      await expect(page.locator('.area-box[data-foreign="true"] .area-box__name', { hasText: project })).toBeVisible();
    }
    // The ref is shown without its scope: the box already says which project, and repeating it in every chip
    // is noise.
    const [first] = foreign;
    await expect(page.locator(".ghost-node", { hasText: first!.split(":")[1]! }).first()).toBeVisible();
  });

  test("a placeholder for a project loaded here opens it, and only that one looks like a link", async ({ page }) => {
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/two.yaml",
          store: {
            projects: [
              { key: "apm", name: "AI PM", items: [{ ref: "MCP-1", area: "MCP", title: "the server", status: "to-do", deps: ["other:OTH-1", "gone:GONE-1", "other:OTH-9", "MCP-404"] }] },
              { key: "other", name: "Other", items: [{ ref: "OTH-1", area: "OTH", title: "a thing elsewhere", status: "to-do" }] },
            ],
          },
        },
      }),
    );
    // Reloaded, since the page is already open on the served store and a new hash alone doesn't fetch it again.
    await page.goto("/#apm");
    await page.reload();
    const loaded = page.locator('.react-flow__node[data-id="area:elsewhere:other"]');
    const missing = page.locator('.react-flow__node[data-id="area:elsewhere:gone"]');
    await expect(loaded).toHaveClass(/opens-project/);
    await expect(missing).not.toHaveClass(/opens-project/);
    await expect(page.locator('.react-flow__node[data-id="elsewhere:gone:GONE-1"]')).not.toHaveClass(/opens-project/);
    // One for a project not loaded here is inert: no detail pane, since selecting it would name an item this project
    // doesn't have, and nowhere to go.
    await page.locator('.react-flow__node[data-id="elsewhere:gone:GONE-1"]').click();
    await expect(page.locator(".detail")).toHaveCount(0);
    await expect(page).toHaveURL(/#apm$/);
    await page.locator('.react-flow__node[data-id="elsewhere:other:OTH-1"]').click();
    await expect(page).toHaveURL(/#other\/OTH-1$/);
  });

  test("a dependency in another project loaded here opens it on that item, and one in a project not loaded stays text", async ({ page }) => {
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/two.yaml",
          store: {
            projects: [
              { key: "apm", name: "AI PM", items: [{ ref: "MCP-1", area: "MCP", title: "the server", status: "to-do", deps: ["other:OTH-1", "gone:GONE-1", "other:OTH-9", "MCP-404"] }] },
              { key: "other", name: "Other", items: [{ ref: "OTH-1", area: "OTH", title: "a thing elsewhere", status: "to-do" }] },
            ],
          },
        },
      }),
    );
    await page.goto("/#apm/MCP-1");
    await page.reload();
    const deps = page.getByRole("list", { name: "Depends on" });
    // Not loaded here: its row says so, and takes no click.
    const gone = deps.locator(".item-row", { hasText: "gone:GONE-1" });
    await expect(gone).toContainText("its plan is not loaded");
    await expect(gone).toBeDisabled();
    // Loaded, but without it (a dangling dependency, here or in another plan): says so rather than blaming the plan.
    for (const dangling of ["other:OTH-9", "MCP-404"]) {
      const row = deps.locator(".item-row", { hasText: dangling });
      await expect(row).toContainText("not in its plan");
      await expect(row).toBeDisabled();
    }
    // Loaded: its status and title, and a click that switches project with the item open.
    const other = deps.locator(".item-row", { hasText: "other:OTH-1" });
    await expect(other).toContainText("a thing elsewhere");
    // A title cut short in the narrow pane is a hover away.
    await expect(other).toHaveAttribute("title", "a thing elsewhere");
    await other.click();
    await expect(page).toHaveURL(/#other\/OTH-1$/);
    await expect(page.locator(".detail .detail__id")).toHaveText("OTH-1");
  });

  test("lists an item's sub-items, and opens a dependency's in place, another project's too (VIEW-85)", async ({ page }) => {
    const item = (ref: string, status: string, deps?: string[]) => ({ ref, area: ref.split("-")[0], title: `title of ${ref}`, status, deps });
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/subitems.yaml",
          store: {
            projects: [
              {
                key: "apm",
                name: "AI PM",
                next: ["MCP-1"],
                items: [
                  item("MCP-1", "to-do", ["MCP-2", "other:OTH-1"]),
                  item("MCP-2", "in-progress"),
                  item("MCP-2.1", "done"),
                  item("MCP-2.2", "review"),
                  item("MCP-2.2.1", "in-progress"),
                  // Two items that each have deps and sub-items, to move the pane between.
                  item("MCP-4", "to-do", ["MCP-5"]),
                  item("MCP-4.1", "to-do"),
                  item("MCP-5", "to-do", ["MCP-2"]),
                  item("MCP-5.1", "to-do"),
                ],
              },
              {
                key: "other",
                name: "Other",
                items: [item("OTH-1", "to-do", ["OTH-2", "OTH-3"]), item("OTH-1.1", "review"), item("OTH-2", "to-do"), item("OTH-3", "done")],
              },
            ],
          },
        },
      }),
    );
    await page.goto("/#apm/MCP-1");
    await page.reload();
    const deps = page.getByRole("list", { name: "Depends on" });
    // MCP-1 has no sub-items, so no such section.
    await expect(page.getByRole("button", { name: /^Sub-items/ })).toHaveCount(0);

    // The arrow is before the row. MCP-2 is in progress with a sub-item done and one in review, so its ring stands in
    // for its icon, its own half disc small inside (VIEW-86).
    const mcp2 = deps.locator(".item-list__head", { has: page.locator(".next__id", { hasText: /^MCP-2$/ }) });
    const fold = mcp2.getByRole("button", { name: "Unfold MCP-2's sub-items" });
    await expect(fold).toHaveText("▸");
    await expect(mcp2.locator(".item-row__status .progress-ring")).toHaveAttribute("title", "1 of 2 done, 1 of 2 in review");
    await expect(mcp2.locator(".progress-ring path:not(.progress-ring__piece)")).toHaveCount(1);
    // A piece for each of the two, and the count in the slot's label.
    await expect(mcp2.locator(".progress-ring__piece")).toHaveCount(2);
    await expect(mcp2.locator(".item-row__status")).toHaveAttribute("aria-label", /, 1 of 2 done, 1 of 2 in review$/);
    // The whole row's hover is the item's full title, its status icon included.
    await expect(mcp2.locator(".item-row")).toHaveAttribute("title", "title of MCP-2");
    await expect(mcp2.locator(".item-row__status")).not.toHaveAttribute("title");
    await fold.click();
    const nested = deps.locator(".item-list--nested");
    // What is still open, as a Next lane lists it, then MCP-2.1, done, behind its count until asked for.
    await expect(nested.locator(".next__id")).toHaveText(["MCP-2.2"]);
    await deps.locator(".done-toggle").click();
    await expect(deps.getByRole("list", { name: "MCP-2's done items" }).locator(".next__id")).toHaveText(["MCP-2.1"]);
    await deps.locator(".done-toggle").click();
    // A sub-item with its own opens them too.
    await nested.getByRole("button", { name: "Unfold MCP-2.2's sub-items" }).click();
    await expect(nested.locator(".next__id", { hasText: "MCP-2.2.1" })).toBeVisible();
    await deps.getByRole("button", { name: "Fold MCP-2's sub-items" }).click();
    await expect(nested).toHaveCount(0);

    // Another project's dependency opens its own plan's sub-items, named with its key, and its deps, the done one
    // included and counted in the ring, as a Next bar does: under a heading each, as it has both. To do, so the ring
    // stands in its status icon's slot (VIEW-86).
    const oth1 = deps.locator(".item-list__head", { has: page.locator(".next__id", { hasText: /^other:OTH-1$/ }) });
    await expect(oth1.locator(".item-row__status .progress-ring")).toHaveAttribute("title", "1 of 3 done, 1 of 3 in review");
    await deps.getByRole("button", { name: "Unfold other:OTH-1's sub-items and dependencies" }).click();
    await expect(deps.locator(".item-list__subhead")).toHaveText(["Sub-items", "Depends on"]);
    await expect(page.getByRole("list", { name: "other:OTH-1's sub-items" }).locator(".item-row")).toContainText("other:OTH-1.1");
    // Its open dep only: OTH-3 is done, counted in the ring above.
    await expect(page.getByRole("list", { name: "other:OTH-1's dependencies" }).locator(".item-row")).toHaveText([/other:OTH-2/]);

    // The parent itself lists them in a section of their own, and a row goes to the sub-item.
    await deps.locator(".item-row", { hasText: "MCP-2" }).first().click();
    await expect(page.locator(".detail .detail__id")).toHaveText("MCP-2");
    const subItems = page.getByRole("list", { name: "Sub-items" });
    await expect(subItems.locator(":scope > li .next__id")).toHaveText(["MCP-2.1", "MCP-2.2"]);
    await subItems.locator(".item-row", { hasText: "MCP-2.1" }).click();
    await expect(page.locator(".detail .detail__id")).toHaveText("MCP-2.1");
    // Each list once, however many items the pane has moved through: the two once shared a key, and React left stale
    // copies of one stacked in the pane. Between two items that both have each, there and back, every time holding
    // the item shown's.
    const listsHold = async (ref: string, dep: string, sub: string) => {
      await expect(page.locator(".detail .detail__id")).toHaveText(ref);
      for (const name of [/^Depends on/, /^Sub-items/]) await expect(page.getByRole("button", { name })).toHaveCount(1);
      await expect(page.getByRole("list", { name: "Depends on" }).locator(".next__id")).toHaveText([dep]);
      await expect(page.getByRole("list", { name: "Sub-items" }).locator(".next__id")).toHaveText([sub]);
    };
    await page.evaluate(() => (location.hash = "#apm/MCP-4"));
    await listsHold("MCP-4", "MCP-5", "MCP-4.1");
    await page.getByRole("list", { name: "Depends on" }).locator(".item-row", { hasText: "MCP-5" }).click();
    await listsHold("MCP-5", "MCP-2", "MCP-5.1");
    // A row's click selects without writing the hash, so back by way of another item for the hash to change.
    await page.evaluate(() => (location.hash = "#apm/MCP-1"));
    await expect(page.locator(".detail .detail__id")).toHaveText("MCP-1");
    await page.evaluate(() => (location.hash = "#apm/MCP-4"));
    await listsHold("MCP-4", "MCP-5", "MCP-4.1");

    // A Next lane's member opens its sub-items the same way, and a ring reads the same.
    await page.locator(".detail").getByRole("button", { name: "Close" }).click();
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    const lane = page.locator('aside.detail[aria-label="Next"] .next-tile__lane');
    const laneOth1 = lane.locator(".item-list__head", { has: page.locator(".next__id", { hasText: /^other:OTH-1$/ }) });
    await expect(laneOth1.locator(".progress-ring")).toHaveAttribute("title", "1 of 3 done, 1 of 3 in review");
    await lane.getByRole("button", { name: "Unfold MCP-2's sub-items" }).click();
    await expect(lane.locator(".item-list--nested .next__id")).toHaveText(["MCP-2.2"]);

    // A lane's row in another project switches to it, and its pane goes back to this project's Next, not that one's.
    await lane.locator(".item-row", { has: page.locator(".next__id", { hasText: /^other:OTH-1$/ }) }).click();
    await expect(page).toHaveURL(/#other\/OTH-1$/);
    const back = page.locator(".detail__back");
    await expect(back).toHaveAttribute("title", "Back to Next in apm");
    await back.click();
    await expect(page).toHaveURL(/#apm$/);
    await expect(page.locator('aside.detail[aria-label="Next"] .next-tile .next__id').first()).toHaveText("MCP-1");
  });

  test("opens the detail pane with the ticket's own prose", async ({ page }) => {
    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();

    const detail = page.locator(".detail");
    await expect(detail.locator(".detail__id")).toHaveText("DATA-1");
    // In full, since the card clamps it and on a phone the pane covers the card (VIEW-44).
    await expect(detail.locator(".detail__title")).toHaveText(items.find((item) => item.ref === "DATA-1")!.title);
    // The body is the ticket's stored prose, so this proves the detail pane shows the right ticket's description.
    await expect(detail.locator(".detail__doc")).toContainText("Drizzle ORM over");
    await expect(detail.getByRole("list", { name: "Depends on" })).toContainText("PLAT-1");
  });

  test("shows the status as a label, not a control, because the dev server may never write", async ({ page }) => {
    // The invariant this pins (VIEW-17): only the MCP-hosted viewer writes. This page is served by the Vite
    // dev server, a *second* process on the same file, and giving it a write path would be the two-writer
    // failure that lost a ticket on 2026-07-30. No token in the URL, so no control - and a plain label rather
    // than a disabled dropdown, since there is nothing here that could ever be enabled.
    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();

    const detail = page.locator(".detail");
    await expect(detail.locator(".detail__status")).toBeVisible();
    await expect(detail.locator("select.detail__status")).toHaveCount(0);
  });

  test("lists a ticket's dependencies with their status and title, folds them, and goes to one", async ({ page }) => {
    await page.locator(".item-node", { hasText: "DATA-3" }).first().click();
    const dependency = items.find((item) => item.ref === "DATA-1")!;
    // Anchored: a ref is a prefix of its siblings' (DATA-1 of DATA-14), so a substring match is a trap here.
    const row = page.getByRole("list", { name: "Depends on" }).locator(".item-row").filter({ has: page.locator(".next__id", { hasText: /^DATA-1$/ }) });
    await expect(row.locator(".next__title")).toHaveText(dependency.title);
    await expect(row.locator(".item-row__status")).toHaveAttribute("aria-label", new RegExp(`^${dependency.status}(,|$)`)); // its ring's count may follow
    // A done one's ref is struck through, as on its card.
    await expect(row.locator(".next__id")).toHaveAttribute("data-strike", String(dependency.status === "done"));

    // A section like the others: folded to its heading and count, and open again.
    const head = page.getByRole("button", { name: /^Depends on/ });
    await head.click();
    await expect(page.getByRole("list", { name: "Depends on" })).toHaveCount(0);
    await head.click();

    await row.click();
    await expect(page.locator(".detail__id")).toHaveText("DATA-1");
  });

  test("filters items out by area", async ({ page }) => {
    // Every leaf item is a card (a parent is drawn as a box instead). Waited for rather than read once, since the
    // cards redraw a frame after the toolbar's count does, and a read in between was the flake this used to have.
    const leaves = items.filter((item) => !items.some((other) => other.ref.startsWith(`${item.ref}.`))).length;
    await expect(page.locator(".item-node")).toHaveCount(leaves);
    const before = leaves;
    const platItems = items.filter((item) => item.area === "PLAT").length;

    await settings(page, "PLAT");

    await page.locator(SETTINGS).click();
    await expect(page.locator(".settings__note")).toHaveText(`${platItems} hidden by these filters`);
    await closeSettings(page);
    // Polled: the subtitle updates a frame before the re-layout drops the filtered cards.
    await expect.poll(() => page.locator(".item-node").count()).toBeLessThan(before);
  });

  test("zooms to an area from the view menu, showing it first if it was hidden (VIEW-36)", async ({ page }) => {
    await expect(page.locator(".item-node").first()).toBeVisible();
    // The canvas as it is when measured: the settings pane docks beside it (VIEW-76), so it is narrower once that
    // is open, and centred means centred in what is visible.
    const offCentre = async () => {
      const canvas = (await page.locator(".react-flow").boundingBox())!;
      const frame = await page.locator('.react-flow__node[data-id="area:PLAT"]').boundingBox();
      if (frame === null) return Infinity;
      return Math.round(Math.abs(frame.x + frame.width / 2 - (canvas.x + canvas.width / 2)) + Math.abs(frame.y + frame.height / 2 - (canvas.y + canvas.height / 2)));
    };

    await page.locator(SETTINGS).click();
    await page.getByRole("button", { name: "Hide PLAT" }).click();
    await expect(page.locator('.react-flow__node[data-id="area:PLAT"]')).toBeHidden();

    // The name goes there, bringing a hidden area back on the way.
    await page.locator(".settings .chip", { hasText: "PLAT" }).first().click();
    await expect(page.getByRole("button", { name: "Hide PLAT" })).toBeVisible();
    await expect.poll(offCentre).toBeLessThan(4);
  });

  test("hides and shows every area at once", async ({ page }) => {
    await expect(page.locator(".item-node").first()).toBeVisible();
    await page.locator(SETTINGS).click();
    await page.getByRole("button", { name: "hide all" }).click();
    await expect(page.locator(".item-node")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "hide all" })).toBeDisabled();
    await page.getByRole("button", { name: "show all" }).click();
    await expect(page.locator(".item-node").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "show all" })).toBeDisabled();
  });

  test("says every item is hidden, and why, and shows them all again from the notice (VIEW-71)", async ({ page }) => {
    await expect(page.locator(".item-node").first()).toBeVisible();
    await expect(page.locator(".graph__notice")).toHaveCount(0);
    await settings(page, "done"); // hidden, so both filters are in play
    await page.locator(SETTINGS).click();
    await page.getByRole("button", { name: "hide all" }).click();
    await closeSettings(page);
    const done = items.filter((item) => item.status === "done").length;
    const notice = page.locator(".graph__notice");
    // An item hidden twice counts under its status, so the two numbers add up to the whole plan.
    await expect(notice).toContainText(
      `All ${items.length} items are hidden by the view filters (${done} done, ${items.length - done} in hidden areas)`,
    );
    await notice.getByRole("button", { name: "show everything" }).click();
    await expect(notice).toHaveCount(0);
    await page.locator(SETTINGS).click();
    await expect(page.locator(".settings__note")).toHaveText("Everything shown");
  });

  test("closes whatever the pane holds on a click on the map's empty ground, not only an item", async ({ page }) => {
    // Bottom left, inside the fit's margin: empty ground, clear of the cards and of the controls at the bottom right.
    const ground = async () => {
      const canvas = (await page.locator(".react-flow__pane").boundingBox())!;
      await page.mouse.click(canvas.x + 8, canvas.y + canvas.height - 8);
    };
    const pane = page.locator(".pane");

    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();
    await expect(page.locator(".detail__id")).toHaveText("DATA-1");
    await ground();
    await expect(pane).toHaveCount(0);

    await page.locator('.react-flow__node[data-id="area:PLAT"]').click({ position: { x: 12, y: 12 } });
    await expect(page.locator('aside[aria-label="Area PLAT"]')).toBeVisible();
    await ground();
    await expect(pane).toHaveCount(0);

    await page.locator(SETTINGS).click();
    await expect(page.locator('aside.detail[aria-label="Settings"]')).toBeVisible();
    await ground();
    await expect(pane).toHaveCount(0);

    await page.locator('.toolbtn[aria-label="Search"]').click();
    await expect(page.locator('aside.detail[aria-label="Search"]')).toBeVisible();
    await ground();
    await expect(pane).toHaveCount(0);
  });

  test("an item's menu closes on Escape, or as the map is pressed, and leaves the item open", async ({ page }) => {
    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();
    const canvas = (await page.locator(".react-flow__pane").boundingBox())!;
    // Pressed and not let go: the click that follows is the map's own, and closes the item too.
    for (const close of [() => page.keyboard.press("Escape"), () => page.mouse.down()]) {
      await page.getByRole("button", { name: "Show this item in" }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await page.mouse.move(canvas.x + 8, canvas.y + canvas.height - 8);
      await close();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(page.locator(".detail__id")).toHaveText("DATA-1");
    }
  });

  test("shows an area in the pane when its frame is clicked, and goes to an item from it (VIEW-49)", async ({ page }) => {
    const plat = items.filter((item) => item.area === "PLAT");
    const open = plat.filter((item) => item.status !== "done");
    // An item selected first: the click on the area clears it, which rebuilds the nodes, and the area's resize
    // handles used to flash and vanish with that rebuild.
    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();
    const frame = page.locator('.react-flow__node[data-id="area:PLAT"]');
    await frame.click({ position: { x: 12, y: 12 } });
    const pane = page.locator('aside[aria-label="Area PLAT"]');
    await page.waitForTimeout(300);
    // Selected, but no handles: resizing is move mode's (VIEW-54).
    await expect(frame.locator(".react-flow__resize-control").first()).toBeHidden();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(frame.locator(".react-flow__resize-control").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pane.locator(".detail__title")).toHaveText("PLAT"); // no `areas` row in the fixture: the key stands in
    await expect(pane.locator(".area-pane__bar")).toHaveAttribute("aria-label", `${plat.length - open.length} of ${plat.length} done`);
    await expect(pane.locator(".item-row")).toHaveCount(open.length); // none of them is in the fixture's next list

    // A row selects its item, and the item's pane replaces the area's.
    await pane.locator(".item-row", { hasText: open[0]!.ref }).click();
    await expect(page.locator('aside[aria-label="Area PLAT"]')).toHaveCount(0);
    await expect(page.locator("aside.detail .detail__id")).toHaveText(open[0]!.ref);
  });

  test("pans the map from a drag begun on a line, and a click on one still selects it (VIEW-79.3)", async ({ page }) => {
    const edge = page.locator('.react-flow__edge[data-id="DATA-1->DATA-4"]');
    // The middle of the line on screen, where nothing but the line is.
    const at = await edge.locator("path.react-flow__edge-path").evaluate((element) => {
      const path = element as SVGPathElement;
      const point = path.getPointAtLength(path.getTotalLength() / 2);
      const matrix = path.getScreenCTM()!;
      return { x: point.x * matrix.a + matrix.e, y: point.y * matrix.d + matrix.f };
    });
    const viewport = () => page.locator(".react-flow__viewport").evaluate((element) => new DOMMatrix((element as HTMLElement).style.transform));
    const before = await viewport();
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 80, at.y + 50, { steps: 8 });
    await page.mouse.up();
    const after = await viewport();
    expect(Math.round(after.e - before.e)).toBe(80);
    expect(Math.round(after.f - before.f)).toBe(50);
    // The pan's own release selected nothing; a click where the line now is does.
    await expect(edge).not.toHaveClass(/animated/);
    await page.mouse.click(at.x + 80, at.y + 50);
    await expect(edge).toHaveClass(/animated/);
  });

  test("captions an item's title with when it was created and modified (VIEW-79.4)", async ({ page }) => {
    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();
    await expect(page.locator("aside.detail .detail__dates")).toHaveText(/^Created .+ · modified .+$/);
  });

  test("leaves out modified for an item untouched since it was created (VIEW-79.4)", async ({ page }) => {
    const untouched = items.find((item) => item.created_at !== undefined && item.created_at === item.updated_at)!;
    await page.locator(".item-node", { hasText: untouched.ref }).first().click();
    await expect(page.locator("aside.detail .detail__dates")).toHaveText(/^Created [^·]+$/);
  });

  test("keeps an area's name on one line, however long (VIEW-79.2)", async ({ page }) => {
    await page.route("**/api/store", async (route) => {
      const json = await (await route.fetch()).json();
      for (const p of json.store.projects)
        if (p.key === "demo") p.areas = [{ key: "DATA", name: "A very long name for the storage area, ".repeat(4), sort_order: 0, id: "a1", created_at: "2026-01-01T00:00:00.000Z" }];
      await route.fulfill({ json });
    });
    await page.reload();
    const name = page.locator('.react-flow__node[data-id="area:DATA"] .area-box__name');
    await expect(name).toBeVisible();
    const box = (await name.boundingBox())!;
    expect(box.height).toBeLessThan(30); // one 18px line
    expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true); // and cut short
  });

  test("docks the pane beside the graph, and remembers a width dragged by its edge (VIEW-50, VIEW-76)", async ({ page }) => {
    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();
    await expect(page.locator(".detail__doc")).toContainText("Drizzle ORM over");
    const pane = page.locator(".pane");
    // Beside the graph, not over it: the canvas ends where the pane begins, so nothing hides under it.
    const canvas = (await page.locator(".graph").boundingBox())!;
    expect(Math.abs(canvas.x + canvas.width - (await pane.boundingBox())!.x)).toBeLessThan(2);

    const handle = (await page.locator(".pane__resize").boundingBox())!;
    const before = (await pane.boundingBox())!.width;
    await page.mouse.move(handle.x + 3, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x - 120, handle.y + handle.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(Math.round(before + 123));

    // Remembered in this browser, and kept when the pane closes and opens on something else.
    expect(await page.evaluate(() => window.localStorage.getItem("attraverso.pane.width"))).toBe(String(Math.round(before + 123)));
    await page.locator(".detail__close").click();
    await expect(pane).toHaveCount(0);
    await page.locator(".item-node", { hasText: "MCP-1" }).first().click();
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(Math.round(before + 123));
  });

  test("fades the pane's bottom edge while there is more to scroll to, and not at the end (VIEW-50)", async ({ page }) => {
    await page.locator(".item-node", { hasText: "DATA-1" }).first().click();
    await expect(page.locator(".detail__doc")).toContainText("Drizzle ORM over");
    // Short enough that an item's pane overflows, with the whole height the pane's since the toolbar is a sidebar
    // (VIEW-73). Shrunk only once the card is clicked, since a card off screen isn't drawn (`onlyRenderVisibleElements`).
    await page.setViewportSize({ width: 1280, height: 240 });
    const pane = page.locator(".pane");
    await expect(pane).toHaveAttribute("data-more", "true");
    await page.locator(".pane .detail").evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    await expect(pane).toHaveAttribute("data-more", "false");
  });

  test("zoomed far out, an area shows its overview in place of its cards, and a click opens it (VIEW-52)", async ({ page }) => {
    const overview = page.locator('.react-flow__node[data-id="overview:DATA"] .area-box__overview');
    const opacity = (locator: typeof overview) => locator.evaluate((element) => Number(getComputedStyle(element).opacity));
    await expect.poll(() => opacity(overview)).toBe(0); // close enough to read the cards: nothing over them

    // Out until the cards are mostly gone and no further, so the frame stays big enough to click.
    await zoomOutUntilFar(page);
    expect(await opacity(overview)).toBeGreaterThan(0.5);
    await expect(overview).toContainText("DATA");
    // Faded but never gone, as a hint there is more to zoom into (VIEW-53).
    const card = await opacity(page.locator(".react-flow__node-item").first());
    expect(card).toBeLessThan(0.65);
    expect(card).toBeGreaterThan(0);

    // The cards no longer take clicks, so one in the middle of the area lands on the area.
    await page.locator('.react-flow__node[data-id="area:DATA"]').click();
    await expect(page.locator('aside[aria-label="Area DATA"]')).toBeVisible();
  });

  test("further out, each area draws a picture of its cards, and the cards come back a little further in than they left (VIEW-78)", async ({ page }) => {
    const canvas = page.locator(".react-flow");
    const scale = () => page.locator(".react-flow__viewport").evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a);
    const hidden = () => page.locator(".react-flow__node-item").first().evaluate((element) => getComputedStyle(element).contentVisibility === "hidden");
    // Small wheel steps, a few percent of zoom each, so a zoom can be landed between the two lines rather than leapt
    // over as a controls button's 20% step would.
    const pane = (await canvas.boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    const zoomUntil = async (done: (zoom: number) => boolean, delta: number) => {
      for (let step = 0; step < 200 && !done(await scale()); step++) await page.mouse.wheel(0, delta);
    };

    // Below 0.26 the cards hide and each open area draws its picture.
    await zoomUntil((zoom) => zoom < 0.255, 20);
    await expect(canvas).toHaveClass(/graph--far/);
    await expect(page.locator(".area-picture").first()).toBeVisible();
    expect(await hidden()).toBe(true);

    // Back in past 0.26 but short of 0.3 it holds, so a zoom resting on the line doesn't swap back and forth.
    await zoomUntil((zoom) => zoom > 0.27, -20);
    expect(await scale()).toBeLessThan(0.3);
    await expect(canvas).toHaveClass(/graph--far/);

    // Past 0.3 the cards are back.
    await zoomUntil((zoom) => zoom > 0.31, -20);
    await expect(canvas).not.toHaveClass(/graph--far/);
    await expect(page.locator(".area-picture")).toHaveCount(0);
    expect(await hidden()).toBe(false);

    // Far out again, then away to the board and back: the graph opens fitted at a readable zoom, so the cards show,
    // though nothing on the way back zoomed across either line.
    await zoomUntil((zoom) => zoom < 0.255, 20);
    await expect(canvas).toHaveClass(/graph--far/);
    await page.getByRole("tab", { name: "board" }).click();
    await page.getByRole("tab", { name: "graph" }).click();
    await expect(page.locator(".react-flow__node-item").first()).toBeVisible();
    await expect.poll(scale).toBeGreaterThan(0.3);
    await expect(canvas).not.toHaveClass(/graph--far/);
    expect(await hidden()).toBe(false);
  });

  test("far out, the selected item's lines stay drawn and every other line is hidden (VIEW-78)", async ({ page }) => {
    await page.locator('.react-flow__node[data-id="DATA-4"]').click();
    const selected = page.locator('.react-flow__edge[data-id="DATA-1->DATA-4"]');
    const other = page.locator(".react-flow__edge:not(.animated)").first();
    await expect(selected).toHaveClass(/animated/);
    await expect(other).toBeVisible();

    const pane = (await page.locator(".react-flow").boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    const far = () => page.evaluate(() => document.querySelector<HTMLElement>(".react-flow")?.dataset.far);
    for (let step = 0; step < 200 && (await far()) !== "true"; step++) await page.mouse.wheel(0, 20);
    await expect(page.locator(".react-flow")).toHaveClass(/graph--far/);

    await expect(selected).toBeVisible();
    await expect(other).toBeHidden();
    // A fixed width on screen, so it's no hairline at a fifth of the size.
    expect(await selected.locator("path").first().evaluate((path) => getComputedStyle(path).vectorEffect)).toBe("non-scaling-stroke");
  });

  test("shows an area's name and description wherever the area is (PROJ-3)", async ({ page }) => {
    // Named in the served plan, as set_area would have left it.
    await page.route("**/api/store", async (route) => {
      const json = await (await route.fetch()).json();
      for (const p of json.store.projects)
        if (p.key === "demo") p.areas = [{ key: "DATA", name: "Storage", description: "Where the plan lives.", sort_order: 0, id: "a1", created_at: "2026-01-01T00:00:00.000Z" }];
      await route.fulfill({ json });
    });
    await page.reload();
    const frame = page.locator('.react-flow__node[data-id="area:DATA"]');
    await expect(frame.locator(".area-box__title .area-box__name")).toHaveText("Storage"); // leading the frame's title
    await expect(frame.locator(".area-box__label")).toHaveText("DATA"); // with the key after it
    const overview = page.locator('.react-flow__node[data-id="overview:DATA"]');
    await expect(overview.locator(".area-box__overview-name")).toHaveText("Storage"); // and the zoomed-out overview
    await expect(overview.locator(".area-box__overview-description")).toHaveText("Where the plan lives.");

    await page.locator(SETTINGS).click();
    await expect(page.locator(".settings .chip", { hasText: "DATA" }).first().locator(".chip__name")).toHaveText("Storage");
    await closeSettings(page);

    await frame.click({ position: { x: 12, y: 12 } });
    await expect(page.locator('aside[aria-label="Area DATA"] .detail__title')).toHaveText("StorageDATA"); // the name, its key beside it
    await expect(page.locator('aside[aria-label="Area DATA"] .area-pane__description')).toHaveText("Where the plan lives.");
  });

  test("captures the full graph for visual inspection", async ({ page }) => {
    // Give the dagre layout and the fitView transition time to settle before capturing.
    await page.waitForTimeout(1200);
    await page.screenshot({ path: "test-results/roadmap-graph.png", fullPage: false });

    await page.locator(".item-node", { hasText: "DATA-5" }).first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: "test-results/roadmap-detail.png", fullPage: false });
  });
});

/**
 * Switching between projects (VIEW-4). These serve a two-project store from a route mock rather than reading
 * the committed one: the thing under test is the viewer's own resolution of the URL against what it was
 * handed, and `/api/store` is exactly that seam. A fixture also keeps the assertions stable, which reading
 * the real store would not - it holds two projects since the `DIST-3` split and could hold more.
 */
test.describe("several projects in one store", () => {
  const TWO_PROJECTS = {
    path: "/tmp/two.yaml",
    store: {
      projects: [
        { key: "apm", name: "AI PM", items: [{ ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do" }] },
        { key: "spanish", name: "Spanish", items: [{ ref: "GRAM-1", area: "GRAM", title: "the subjunctive", status: "in-progress" }] },
      ],
    },
  };

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.route("**/api/store", (route) => route.fulfill({ json: TWO_PROJECTS }));
  });

  test("shows the agreed order on load, jumps to an item from it, and closes on request (PROJ-8)", async ({ page }) => {
    // A fixture, not the committed store: `next` is a live list that empties as work moves to review, so a
    // test reading it would assert nothing on the day it is empty and pass for the wrong reason on every other.
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/one.yaml",
          store: {
            projects: [
              {
                key: "apm",
                name: "AI PM",
                next: ["MCP-2", "MCP-1"],
                items: [
                  { ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do" },
                  { ref: "MCP-2", area: "MCP", title: "the tool boundary", status: "in-progress" },
                ],
              },
            ],
          },
        },
      }),
    );
    await page.goto("/");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();

    // Closed on load, and the sidebar's button opens it in the right-hand pane, in the order agreed rather than the
    // order the items are in.
    const list = page.locator('aside.detail[aria-label="Next"]');
    await expect(list).toHaveCount(0);
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    await expect(list.locator(".next-tile__main")).toHaveCount(2);
    await expect(list.locator(".next-tile__main").first()).toContainText("MCP-2");

    // The point of the list: a jump list into the graph, not a second copy of it. The item takes the pane, with
    // the way back to the list.
    await list.locator(".next-tile__main").first().click();
    await expect(page.locator(".detail__id")).toHaveText("MCP-2");
    await page.getByRole("button", { name: "Back to Next" }).click();
    await expect(list.locator(".next-tile__main")).toHaveCount(2);

    // Dismissible, leaving the sidebar's button with the count (VIEW-73), so closing it does not hide that an order
    // exists, and the button opens it again.
    await list.getByRole("button", { name: "Close" }).click();
    await expect(list).toHaveCount(0);
    await expect(page.locator(".topbar .toolbtn", { hasText: "next" })).toBeEnabled();
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    await expect(list.locator(".next-tile__main")).toHaveCount(2);
  });

  test("keeps where the Next list was scrolled to, across opening an item and closing the pane", async ({ page }) => {
    const refs = Array.from({ length: 30 }, (_, n) => `LONG-${n + 1}`);
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/long.yaml",
          store: { projects: [{ key: "apm", name: "AI PM", next: refs, items: refs.map((ref) => ({ ref, area: "LONG", title: `entry ${ref}`, status: "to-do" })) }] },
        },
      }),
    );
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto("/#apm");
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    const board = page.locator('aside.detail[aria-label="Next"] .next-board');
    await board.evaluate((element) => (element.scrollTop = 900));
    // Saved once scrolling settles.
    await expect.poll(() => page.evaluate(() => Number(localStorage.getItem("attraverso.next.scroll.apm")))).toBeGreaterThan(800);
    const top = () => board.evaluate((element) => element.scrollTop);
    expect(await top()).toBeGreaterThan(800);

    // An item opened from it replaces the pane; back to the list, it is where it was.
    await board.locator(".next-tile__main").nth(20).click();
    await expect(page.locator(".detail .detail__id")).toHaveText("LONG-21");
    await page.locator(".detail__back").click();
    await expect.poll(top).toBeGreaterThan(800);

    // Kept in this browser, so closed and opened again (or reloaded: this suite clears storage on every load, so the
    // reload itself is not exercised here) it is put back.
    expect(Number(await page.evaluate(() => localStorage.getItem("attraverso.next.scroll.apm")))).toBeGreaterThan(800);
    await page.locator('aside.detail[aria-label="Next"]').getByRole("button", { name: "Close" }).click();
    await expect(board).toHaveCount(0);
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    await expect.poll(top).toBeGreaterThan(800);
  });

  test("draws Next as tiles, a push's open work under it, and keeps a fold (VIEW-75.1)", async ({ page }) => {
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/two.yaml",
          store: {
            projects: [
              {
                key: "apm",
                name: "AI PM",
                next: ["PUSH-1", "MCP-4", "PUSH-2", "PUSH-3", "MCP-1"],
                items: [
                  // `apm:MCP-6` names this project by its own key: valid, and resolved here as get_project resolves it.
                  { ref: "PUSH-1", area: "PUSH", title: "the release", status: "to-do", deps: ["MCP-1", "MCP-3", "apm:MCP-6", "web:VIEW-1"] },
                  { ref: "PUSH-2", area: "PUSH", title: "a big push", status: "to-do", deps: ["BIG-1", "BIG-2", "BIG-3", "BIG-4", "BIG-5", "BIG-6", "BIG-7", "BIG-8"] },
                  { ref: "PUSH-3", area: "PUSH", title: "its only work drawn above", status: "to-do", deps: ["MCP-1"] },
                  { ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do" },
                  { ref: "MCP-3", area: "MCP", title: "already shipped", status: "done" },
                  { ref: "MCP-4", area: "MCP", title: "being built", status: "in-progress" },
                  { ref: "MCP-5", area: "MCP", title: "in progress, not on Next", status: "in-progress" },
                  { ref: "MCP-6", area: "MCP", title: "also shipped", status: "done" },
                  ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ ref: `BIG-${n}`, area: "BIG", title: `piece ${n}`, status: "to-do" })),
                  { ref: "BIG-8", area: "BIG", title: "piece 8", status: "done" },
                ],
              },
              { key: "web", name: "Web", items: [{ ref: "VIEW-1", area: "VIEW", title: "the other plan's piece", status: "review" }] },
            ],
          },
        },
      }),
    );
    await page.goto("/#apm");
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    const pane = page.locator('aside.detail[aria-label="Next"]');

    // Every entry at its place on Next, MCP-4 in progress included: there is no Now section to lift it above the order,
    // and the list has no heading of its own under the pane's (MCP-5 is in progress but not on Next, so not drawn).
    // The push is numbered by its place on Next, its progress counting the done pieces (the self-scoped one resolved,
    // not drawn as a plan not loaded) and its lane only the open ones, another plan's with its key.
    const tileOf = (ref: string) =>
      pane.locator(".next-tile").filter({ has: page.locator(".next-tile__main .next__id", { hasText: new RegExp(`^${ref}$`) }) });
    await expect(pane.getByRole("region", { name: "Now" })).toHaveCount(0);
    await expect(pane.locator("h3")).toHaveCount(0);
    const push = tileOf("PUSH-1");
    await expect(push.locator(".next-tile__main .next__pos")).toHaveText("1");
    await expect(push.locator(".next-tile__main")).toContainText("2 of 4 done");
    await expect(push.locator(".next-tile__member")).toHaveText([/web:VIEW-1/, /MCP-1/]);
    // Its done pieces, counted below the lane's rows, listed only when asked for.
    await expect(push.locator(".next-tile__lane li:last-child .done-toggle")).toHaveText("+2 items done");
    // Clicked, it lists them in place, below it; clicked again, it hides them.
    await push.locator(".done-toggle").click();
    await expect(push.locator(".next-tile__member")).toHaveText([/web:VIEW-1/, /MCP-1/, /MCP-3/, /MCP-6/]);
    await push.locator(".done-toggle").click();
    await expect(push.locator(".next-tile__member")).toHaveCount(2);
    // Numbered by place on Next; MCP-1, drawn under PUSH-1 rather than as its own tile, keeps its 5 beside it there, so
    // every gap is explained where the item is, with no footnote.
    await expect(pane.getByRole("list", { name: "Next entries" }).locator(".next-tile__main .next__pos")).toHaveText(["1", "2", "3", "4"]);
    await expect(tileOf("MCP-4").locator(".next-tile__main .next__pos")).toHaveText("2");
    await expect(push.locator(".next-tile__member", { hasText: "MCP-1" }).locator(".next-tile__place")).toHaveText("#5");
    await expect(pane.getByText("Also on Next")).toHaveCount(0);

    // A lane past MEMBERS_SHOWN lists its first six, and opens out in place to the rest, and back.
    const big = tileOf("PUSH-2");
    await expect(big.locator(".next-tile__member")).toHaveCount(6);
    const more = big.locator(".next-tile__more");
    await expect(more).toHaveText("And 1 more");
    // What is finished comes after everything left, so not until the rest is listed.
    await expect(big.locator(".done-toggle")).toHaveCount(0);
    await more.click();
    await expect(big.locator(".next-tile__member")).toHaveCount(7);
    await expect(big.locator(".done-toggle")).toHaveText("+1 item done");
    await expect(more).toHaveText("Show fewer");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    // Still the pane: listing the rest selects nothing.
    await expect(page.locator('aside.detail[aria-label="Next"]')).toBeVisible();
    await more.click();
    await expect(big.locator(".next-tile__member")).toHaveCount(6);
    await expect(more).toHaveText("And 1 more");
    // A lane holding only work drawn above says where, and its fold shows no count of open members, which would be 0.
    const above = tileOf("PUSH-3");
    await expect(above.locator(".next-tile__member")).toHaveCount(0);
    await expect(above.locator(".next-tile__note")).toHaveText("MCP-1 already appears above in PUSH-1");
    await above.getByRole("button", { name: "Fold PUSH-3" }).click();
    await expect(above.getByRole("button", { name: "Unfold PUSH-3" })).toHaveText("");
    await above.getByRole("button", { name: "Unfold PUSH-3" }).click();
    // Its refs are links to their items.
    await above.locator(".next-tile__note-ref", { hasText: "PUSH-1" }).click();
    await expect(page.locator(".detail .detail__id")).toHaveText("PUSH-1");
    await page.locator(".detail__back").click();

    // A member is a jump to its item, as a tile is.
    await push.locator(".next-tile__member", { hasText: "MCP-1" }).click();
    await expect(page.locator(".detail__id")).toHaveText("MCP-1");
    await page.getByRole("button", { name: "Back to Next" }).click();

    // Folded, kept in this browser for the project, and still folded when the pane is drawn afresh. (Not a reload:
    // this suite clears storage on every load.)
    await push.getByRole("button", { name: "Fold PUSH-1" }).click();
    await expect(push.locator(".next-tile__member")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("attraverso.next.folded.apm"))).toBe('["PUSH-1"]');
    await pane.getByRole("button", { name: "Close" }).click();
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    await expect(push.getByRole("button", { name: "Unfold PUSH-1" })).toBeVisible();
    await expect(push.locator(".next-tile__member")).toHaveCount(0);

    // Another loaded plan's member opens that plan with the item selected, as its card in a nested box does.
    await push.getByRole("button", { name: "Unfold PUSH-1" }).click();
    await push.locator(".next-tile__member", { hasText: "web:VIEW-1" }).click();
    await expect(page).toHaveURL(/#web\/VIEW-1$/);
    await expect(page.locator(".detail__id")).toHaveText("VIEW-1");
  });

  test("lays the items out by status and area on the board, in the agreed order, from the Next pane (VIEW-46)", async ({ page }) => {
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/one.yaml",
          store: {
            projects: [
              {
                key: "apm",
                name: "AI PM",
                next: ["MCP-3", "MCP-2"],
                items: [
                  { ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do" },
                  { ref: "MCP-2", area: "MCP", title: "the tool boundary", status: "to-do" },
                  { ref: "MCP-3", area: "MCP", title: "the error shape", status: "to-do" },
                  { ref: "DATA-1", area: "DATA", title: "the schema", status: "in-progress" },
                ],
              },
            ],
          },
        },
      }),
    );
    await page.goto("/");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await page.getByRole("tab", { name: "board" }).click();

    const board = page.getByRole("grid", { name: "Board" });
    // The corner holds the project switcher on a wide screen (VIEW-73), with no context sections here to sit beside it.
    await expect(board.getByRole("columnheader")).toHaveText(["AI PM", /planning/i, /to-do/i, /in-progress/i, /review/i, /done/i]);
    // A first visit starts with the pane closed, on the board as anywhere; the sidebar's button opens it.
    await expect(page.locator('aside.detail[aria-label="Next"]')).toHaveCount(0);
    await expect(page.locator(".topbar .toolbtn", { hasText: "next" })).toHaveCount(1);
    // The agreed order's own lane first, then the areas in the plan's order, as the graph has them.
    const heads = board.getByRole("rowheader");
    await expect(heads.locator(".board__lane-name")).toHaveText([/Next/, /MCP/, /DATA/]);
    await expect(board.getByRole("gridcell", { name: "Next to-do" }).locator(".board__ref")).toHaveText(["MCP-3", "MCP-2"]);

    // The areas start folded to a count per column, and open on a click.
    const todoCell = board.getByRole("gridcell", { name: "MCP to-do" });
    await expect(todoCell.locator(".board__folded")).toHaveText("3");
    await heads.filter({ hasText: "MCP" }).click();
    // The agreed order first and numbered, then the rest as the plan lists them.
    const todo = todoCell.locator(".board__card");
    await expect(todo.locator(".board__ref")).toHaveText(["MCP-3", "MCP-2", "MCP-1"]);
    await expect(todo.first().locator(".board__next")).toHaveText("#1");
    await expect(todo.last().locator(".board__next")).toHaveCount(0);

    // A card opens in the pane like any other, and the board stays.
    await heads.filter({ hasText: "DATA" }).click();
    await board.locator(".board__card", { hasText: "DATA-1" }).click();
    await expect(page.locator(".detail__id")).toHaveText("DATA-1");
    await expect(board).toBeVisible();

    // Its menu shows it elsewhere: not on the calendar, having no date, and on the graph with it still open.
    await page.getByRole("button", { name: "Show this item in" }).click();
    await expect(page.getByRole("menuitem", { name: "Show on the calendar" })).toBeDisabled();
    await page.getByRole("menuitem", { name: "Show in the graph" }).click();
    await expect(page.getByRole("tab", { name: "graph" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('.react-flow__node[data-id="DATA-1"]')).toBeInViewport();
    await expect(page.locator(".detail__id")).toHaveText("DATA-1");
  });

  test("scrolls the board to an item once, not again each time the board is opened", async ({ page }) => {
    // Thirty lanes, so the last one is well below the fold.
    const areas = Array.from({ length: 30 }, (_, index) => `A${String(index + 1).padStart(2, "0")}`);
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/one.yaml",
          store: { projects: [{ key: "apm", name: "AI PM", items: areas.map((area) => ({ ref: `${area}-1`, area, title: `in ${area}`, status: "to-do" })) }] },
        },
      }),
    );
    await page.goto("/#apm/A30-1");
    await page.getByRole("button", { name: "Show this item in" }).click();
    await page.getByRole("menuitem", { name: "Show on the board" }).click();
    const board = page.getByRole("grid", { name: "Board" });
    await expect(board.locator('.board__card[data-ref="A30-1"]')).toBeInViewport();

    // Closed, and the board left and opened again: it starts at the top, rather than going back to that item.
    await page.locator("aside.detail .detail__close").click();
    await page.getByRole("tab", { name: "graph" }).click();
    await page.getByRole("tab", { name: "board" }).click();
    await expect(board.getByRole("rowheader").first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(await board.evaluate((element) => element.scrollTop)).toBe(0);
  });

  test("shows an item's measurements under its prose, summarised (METRIC-4)", async ({ page }) => {
    // A fixture for the same reason the order panel uses one: the committed store's measurements are live
    // data that will grow and change, so a test reading them asserts less every time it runs.
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/one.yaml",
          store: { projects: [{ key: "apm", name: "AI PM", items: [{ ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do", body: "prose" }] }] },
          metrics: {
            apm: [
              { ref: "MCP-1", metric: "export_ms", count: 3, latest: 13, latestText: null, latestAt: "2026-09-03T16:00:00.000Z", firstAt: "2026-09-01T16:00:00.000Z", units: ["ms"], values: [], distinctValues: 0 },
              { ref: "MCP-1", metric: "body_weight", count: 2, latest: 172, latestText: null, latestAt: "2026-09-03T16:00:00.000Z", firstAt: "2026-09-02T16:00:00.000Z", units: ["kg", "lb"], values: [], distinctValues: 0 },
              { ref: "MCP-1", metric: "plan_save", count: 3, latest: null, latestText: null, latestAt: "2026-09-03T16:00:00.000Z", firstAt: "2026-09-01T16:00:00.000Z", units: [], values: [], distinctValues: 0 },
              { ref: "MCP-1", metric: "sleep_quality", count: 5, latest: null, latestText: "restless", latestAt: "2026-09-03T16:00:00.000Z", firstAt: "2026-09-01T16:00:00.000Z", units: [], values: [{ text: "restless", count: 3 }, { text: "sound", count: 2 }], distinctValues: 2 },
            ],
          },
        },
      }),
    );
    await page.goto("/#apm");
    await page.locator(".item-node", { hasText: "MCP-1" }).first().click();

    // A summary per metric, never a series: one row each however many readings there are.
    await expect(page.locator(".metrics__table tr")).toHaveCount(4);
    // A categorical reads as its distribution, which is what the latest value alone cannot say.
    await expect(page.locator(".metrics__table tr", { hasText: "sleep_quality" })).toContainText("restless x3, sound x2");
    await expect(page.locator(".metrics__table tr").first()).toContainText("3 readings");
    // Mixed units are marked here too, not only at the query layer.
    await expect(page.locator('.metrics__value[data-mixed="true"]')).toHaveCount(1);
    // A group node has no reading of its own, so its value cell is empty rather than showing a false dash -
    // and it counts occurrences, because "3 readings" is wrong for a row that has none.
    const group = page.locator(".metrics__table tr", { hasText: "plan_save" });
    await expect(group.locator(".metrics__value")).toHaveText("");
    await expect(group.locator(".metrics__count")).toContainText("3 occurrences");

    // Open by default, and collapsible - the count stays visible when closed, so a shut section still says
    // whether it holds anything.
    const heading = page.locator(".section__head", { hasText: "Metrics" });
    await expect(heading).toHaveAttribute("aria-expanded", "true");
    await heading.click();
    await expect(page.locator(".metrics__table")).toHaveCount(0);
    await expect(heading).toContainText("4");
    await heading.click();
    await expect(page.locator(".metrics__table")).toHaveCount(1);
  });

  test("opens on an empty order too, saying how to fill it, named by project", async ({ page }) => {
    // The shared fixture holds two projects and no `next`, so the hash picks one and the panel has nothing to list.
    await page.goto("/#apm");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    const pane = page.locator('aside.detail[aria-label="Next"]');
    await expect(pane).toHaveCount(0);
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    await expect(pane.locator(".next__project")).toHaveText("AI PM");
    await expect(pane.locator(".next-board__empty")).toContainText("Ask the agent to add items to the Next list");
  });

  test("opens the pane as it was left, over a reload, and closed once closed", async ({ page }) => {
    // A reload of this page would run its init script, which clears storage, so a second tab of the same browser,
    // which shares it and has no such script, stands in for one, served the same store.
    const reload = async () => {
      const again = await page.context().newPage();
      await again.route("**/api/store", (route) => route.fulfill({ json: TWO_PROJECTS }));
      await again.goto("/#apm");
      await expect(again.locator(".react-flow__node").first()).toBeVisible();
      return again;
    };
    await page.goto("/#apm");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    await expect(page.locator('aside.detail[aria-label="Next"]')).toHaveCount(1);
    const second = await reload();
    const pane = second.locator('aside.detail[aria-label="Next"]');
    await expect(pane).toHaveCount(1);
    await pane.getByRole("button", { name: "Close" }).click();
    const third = await reload();
    await expect(third.locator('aside.detail[aria-label="Next"]')).toHaveCount(0);
  });

  test("opens the first project when none is named, and offers the others (VIEW-31)", async ({ page }) => {
    await page.goto("/");

    // The first project's graph, with the switcher beside it naming every project, so the others are never
    // hidden - which was the reason the viewer used to prompt instead.
    await expect(page.locator(".item-node").first()).toBeVisible();
    // On a wide screen, floating at the canvas's top left (VIEW-73).
    await expect(page.locator(".project-fab")).toBeVisible();
    await page.locator(".project-fab").click();
    await expect(page.locator(".project-menu__project")).toHaveCount(2);
    await page.keyboard.press("Escape");
  });

  test("switches project from the toolbar, and the URL follows so the link can be shared", async ({ page }) => {
    await page.goto("/");
    // The wide screen's menu of our own (VIEW-63.2), which also ticks nested plans onto the graph.
    await page.locator(".project-fab").click();
    await page.locator(".project-menu__project", { hasText: "Spanish" }).click();

    expect(page.url()).toContain("#spanish");
    await expect(page.locator(".item-node", { hasText: "GRAM-1" })).toBeVisible();
    await expect(page.locator(".item-node", { hasText: "MCP-1" })).toHaveCount(0);
  });

  test("opens directly on the project named in the hash, which is what open_viewer hands back", async ({ page }) => {
    await page.goto("/#spanish");

    await expect(page.locator(".item-node", { hasText: "GRAM-1" })).toBeVisible();
    await expect(page.locator(".graph__notice")).toHaveCount(0);
  });

  test("says an unknown key is unknown, and names the real ones", async ({ page }) => {
    await page.goto("/#german");

    await expect(page.locator(".graph__notice")).toContainText('No project "german"');
    await expect(page.locator(".graph__notice")).toContainText("apm, spanish");
    await expect(page.locator(".item-node")).toHaveCount(0); // never a silent fallback to the first project
  });
});

/**
 * A plan nested below the one shown (`VIEW-63.2`), from a route mock whose `nesting` puts `sub` inside `apm`, as the
 * host does for a plan file in a folder below another's.
 */
test.describe("a nested plan on its parent's graph", () => {
  const NESTED = {
    path: "/tmp/repo/attraverso.yaml",
    nesting: { sub: "apm" },
    store: {
      projects: [
        { key: "apm", name: "AI PM", items: [{ ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do", deps: ["sub:SUB-1"] }] },
        { key: "sub", name: "The sub plan", items: [{ ref: "SUB-1", area: "SUB", title: "a nested card", status: "to-do" }] },
      ],
    },
  };

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.route("**/api/store", (route) => route.fulfill({ json: NESTED }));
  });

  test("ticks it onto the graph, keeps the tick across a reload, and opens its card on its own page", async ({ page }) => {
    // Cleared once rather than in an init script, which would run again on the reload and wipe the tick under test.
    await page.goto("/#apm");
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await expect(page.locator(".item-node", { hasText: "MCP-1" })).toBeVisible();
    // Not drawn until ticked: its link ends on a placeholder for now.
    await expect(page.locator('[data-nested="true"]')).toHaveCount(0);

    await page.locator(".project-fab").click();
    const tick = page.locator(".project-menu__row", { hasText: "The sub plan" }).getByRole("checkbox");
    await expect(tick).not.toBeChecked();
    await tick.check();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-nested="true"]')).toHaveCount(1);
    await expect(page.locator(".project-fab__more")).toHaveText("+1");
    const card = page.locator('.react-flow__node[data-id="elsewhere:sub:SUB-1"]');
    await expect(card).toBeVisible();

    await page.reload();
    await expect(card).toBeVisible();

    await card.click();
    await expect(page).toHaveURL(/#sub\/SUB-1$/);
    await expect(page.locator("aside.detail .detail__id")).toHaveText("SUB-1");
  });

  test("draws each card's progress from its own plan, a ref the two share included (VIEW-86)", async ({ page }) => {
    // `parent` from the dotted ref, as the host sends it: the graph draws a parent's box from it.
    const item = (ref: string, status: string, deps?: string[]) => {
      const dot = ref.lastIndexOf(".");
      return { ref, area: ref.split("-")[0], title: `title of ${ref}`, status, deps, ...(dot === -1 ? {} : { parent: ref.slice(0, dot) }) };
    };
    const store = {
      projects: [
        {
          key: "apm",
          name: "AI PM",
          next: ["PAR-1", "OPS-1"],
          items: [
            item("ALL-1", "to-do", ["ALL-2"]),
            item("ALL-2", "done"),
            item("OPS-1", "to-do"),
            item("OPS-1.1", "to-do"),
            item("PAR-1", "to-do"),
            item("PAR-1.1", "done"),
            item("PAR-1.2", "to-do"),
          ],
        },
        // OPS-1 again, with a member done where the root's has none: its box counts its own plan's.
        { key: "sub", name: "The sub plan", items: [item("OPS-1", "to-do"), item("OPS-1.1", "done"), item("OPS-1.2", "to-do"), item("SUB-1", "to-do", ["SUB-2"]), item("SUB-2", "done")] },
      ],
    };
    await page.route("**/api/store", (route) => route.fulfill({ json: { ...NESTED, store } }));
    await page.goto("/#apm");
    await showNested(page, "sub");
    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

    // A to-do parent box with a member done draws the ring in its status slot; one with nothing done keeps its icon.
    await expect(node("PAR-1").locator(".ticket-box__status .progress-ring")).toHaveAttribute("title", "1 of 2 done");
    await expect(node("OPS-1").locator(".ticket-box__status .progress-ring")).toHaveCount(0);
    await expect(node("OPS-1").locator(".ticket-box__status .status-icon")).toBeVisible();
    // Every member done: a full ring, on a card.
    await expect(node("ALL-1").locator(".item-node__status .progress-ring")).toHaveAttribute("title", /^(\d+) of \1 done$/);

    // The nested plan's cards count their own plan's members, whether or not the root has an item of that ref.
    await expect(node("elsewhere:sub:OPS-1").locator(".ticket-box__status .progress-ring")).toHaveAttribute("title", "1 of 2 done");
    await expect(node("elsewhere:sub:SUB-1").locator(".item-node__status .progress-ring")).toHaveAttribute("title", "1 of 1 done");

    // A Next tile keeps its own icon always, its bar saying the progress a row's ring would.
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    const tile = (ref: string) => page.locator('aside.detail[aria-label="Next"] .next-tile', { has: page.locator(".next-tile__main .next__id", { hasText: new RegExp(`^${ref}$`) }) });
    await expect(tile("PAR-1").locator(".next-tile__status")).toHaveCount(1);
    await expect(tile("PAR-1").locator(".next-tile__progress")).toContainText("1 of 2 done");
    await expect(tile("OPS-1").locator(".next-tile__status")).toHaveCount(1);
  });

  test("titles its areas with that plan's names and descriptions, as its own page does", async ({ page }) => {
    const [root, sub] = NESTED.store.projects;
    const named = { ...sub!, areas: [{ key: "SUB", name: "Sub things", description: "What the sub plan holds." }] };
    await page.route("**/api/store", (route) => route.fulfill({ json: { ...NESTED, store: { projects: [root!, named] } } }));
    await page.goto("/#apm");
    await showNested(page, "sub");
    const area = page.locator('.react-flow__node[data-id="elsewhere:sub:area:SUB"]');
    await expect(area.locator(".area-box__name")).toHaveText("Sub things");
    await expect(area.locator(".area-box__label")).toHaveText("SUB");
    // Its zoomed-out overview, faded until then but always there, carries the description.
    await expect(page.locator('.react-flow__node[data-id="elsewhere:sub:overview:SUB"]')).toContainText("What the sub plan holds.");
  });

  test("shrinks its name to the box's whole width far out, not short of it", async ({ page }) => {
    await page.goto("/#apm");
    await showNested(page, "sub");
    await expect(page.locator('[data-nested="true"]')).toHaveCount(1);
    await zoomOutUntilFar(page);
    // The box less the label's inset either side, which the name now fills, in the box's own units.
    const fit = await nestedTitleFit(page);
    expect(fit.label).toBeLessThanOrEqual(fit.room + 1);
    expect(fit.label).toBeGreaterThan(fit.room * 0.97);
  });

  test("keeps a long name at twice the box's title far out, cut off with an ellipsis rather than shrunk past reading", async ({ page }) => {
    const [root, sub] = NESTED.store.projects;
    const long = { ...sub!, name: "A nested plan with a name far too long to fit across its little box" };
    await page.route("**/api/store", (route) => route.fulfill({ json: { ...NESTED, store: { projects: [root!, long] } } }));
    await page.goto("/#apm");
    await showNested(page, "sub");
    await expect(page.locator('[data-nested="true"]')).toHaveCount(1);
    await zoomOutUntilFar(page);
    const shown = await page.locator(".area-box__project").evaluate((label: HTMLElement) => {
      const name = label.querySelector<HTMLElement>(".area-box__name")!;
      return {
        size: parseFloat(getComputedStyle(label).fontSize),
        cut: name.scrollWidth > name.clientWidth,
        ellipsis: getComputedStyle(name).textOverflow,
      };
    });
    const fit = await nestedTitleFit(page);
    expect(shown.size).toBe(36);
    expect(fit.label).toBeLessThanOrEqual(fit.room + 1);
    expect(shown.cut).toBe(true);
    expect(shown.ellipsis).toBe("ellipsis");
    await expect(page.locator(".area-box__project .area-box__count")).toBeVisible();
  });

  test("leaves the layout alone when it is ticked on and off, with auto layout on (VIEW-79.5)", async ({ page }) => {
    // A second card beside the one dragged, since a lone card is its area and settles back to where it was.
    const [root, sub] = NESTED.store.projects;
    const second = { ref: "MCP-2", area: "MCP", title: "the tools", status: "to-do" };
    await page.route("**/api/store", (route) =>
      route.fulfill({ json: { ...NESTED, store: { projects: [{ ...root!, items: [...root!.items, second] }, sub!] } } }),
    );
    await page.goto("/#apm");
    await page.evaluate(() => {
      window.localStorage.clear();
      window.localStorage.setItem("attraverso.layout.auto", "on");
    });
    await page.reload();
    const card = page.locator('.react-flow__node[data-id="MCP-1"]');
    await expect(card).toBeVisible();

    const laidOut = (await transforms(page))["MCP-1"];
    const dropped = await dragAway(page, "MCP-1");
    expect(dropped).not.toBe(laidOut);

    // A reset would put the card back where the layout puts it; a tick on and off leaves it where it was dropped.
    const tick = async () => {
      await page.locator(".project-fab").click();
      await page.locator(".project-menu__nested", { hasText: "The sub plan" }).getByRole("checkbox").click();
      await page.keyboard.press("Escape");
    };
    await tick();
    await expect(page.locator('[data-nested="true"]')).toHaveCount(1);
    await tick();
    await expect(page.locator('[data-nested="true"]')).toHaveCount(0);
    expect((await transforms(page))["MCP-1"]).toBe(dropped);
  });

  test("lists every plan once, nested: a nested plan's row ticks it and its open mark switches to it, with all and none", async ({ page }) => {
    await page.goto("/#apm");
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await page.locator(".project-fab").click();
    const rows = page.locator(".project-menu__row");
    // One list: each plan once, the nested one indented under its parent.
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("AI PM");
    await expect(rows.nth(1)).toContainText("The sub plan");
    expect(await rows.nth(1).evaluate((row) => parseFloat(getComputedStyle(row).paddingLeft))).toBeGreaterThan(0);
    // The plan shown has no checkbox; the one nested in it does.
    await expect(rows.nth(0).getByRole("checkbox")).toHaveCount(0);
    const tick = rows.nth(1).getByRole("checkbox");

    const all = page.locator(".project-menu__bulk").getByRole("button", { name: "all" });
    const none = page.locator(".project-menu__bulk").getByRole("button", { name: "none" });
    await expect(none).toBeDisabled();
    await all.click();
    await expect(tick).toBeChecked();
    await expect(all).toBeDisabled();
    await expect(page.locator('[data-nested="true"]')).toHaveCount(1);
    await none.click();
    await expect(tick).not.toBeChecked();
    await expect(page.locator('[data-nested="true"]')).toHaveCount(0);

    // A click on a nested plan's name ticks it, as the checkbox does, and leaves the menu open on the same plan.
    await rows.nth(1).getByText("The sub plan").click();
    await expect(tick).toBeChecked();
    await expect(page).toHaveURL(/#apm$/);
    await rows.nth(1).getByText("The sub plan").click();
    await expect(tick).not.toBeChecked();

    // Its open mark, shown on hover, switches to it. From there its parent is a name to switch to, with no checkbox,
    // and there is nothing to tick.
    await rows.nth(1).hover();
    await rows.nth(1).getByRole("button", { name: "Open The sub plan" }).click();
    await expect(page).toHaveURL(/#sub$/);
    await page.locator(".project-fab").click();
    await expect(page.locator(".project-menu__row").getByRole("checkbox")).toHaveCount(0);
    await expect(page.locator(".project-menu__bulk")).toHaveCount(0);
  });

  test("opens a long project list on the plan shown, with its heading staying put as the list scrolls", async ({ page }) => {
    // Forty plans nested in `apm`, so the list is far longer than the menu.
    const many = Array.from({ length: 40 }, (_, index) => ({
      key: `p${index}`,
      name: `Plan ${index}`,
      items: [{ ref: `P${index}-1`, area: `P${index}`, title: "a card", status: "to-do" }],
    }));
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: { ...NESTED, nesting: Object.fromEntries(many.map((p) => [p.key, "apm"])), store: { projects: [NESTED.store.projects[0], ...many] } },
      }),
    );
    await page.goto("/#p35");
    await page.locator(".project-fab").click();
    const panel = page.locator(".project-menu__panel");
    const current = panel.locator('[aria-current="true"]');
    await expect(current).toHaveText("Plan 35");
    await expect(current).toBeInViewport();
    expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    // Scrolled further, the heading with all and none is still at the top of the menu.
    await panel.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    const head = (await panel.locator(".project-menu__head").boundingBox())!;
    const box = (await panel.boundingBox())!;
    expect(Math.abs(head.y - box.y)).toBeLessThan(3);
  });

  test("draws a ticked plan as a satellite outside the root's areas, moving none of them and saving nothing (VIEW-63.2.1)", async ({ page }) => {
    // A nested plan big enough that its box, were it packed among the root's areas, would push them aside.
    const subItems = Array.from({ length: 8 }, (_, index) => ({ ref: `SUB-${index + 1}`, area: "SUB", title: `nested card ${index + 1}`, status: "to-do" }));
    const rootItems = [
      { ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do", deps: ["sub:SUB-1"] },
      { ref: "DATA-1", area: "DATA", title: "the schema", status: "to-do" },
      { ref: "VIEW-1", area: "VIEW", title: "the graph", status: "to-do" },
    ];
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          ...NESTED,
          store: {
            projects: [
              // The placeholder box for MCP-1's link sits top left with MCP just under it, so a box holding the whole
              // nested plan in its place has to push MCP down.
              { key: "apm", name: "AI PM", items: rootItems, layout: { "area:elsewhere:sub": "0,0", "area:MCP": "0,120", "area:DATA": "320,0", "area:VIEW": "320,210" } },
              { key: "sub", name: "The sub plan", items: subItems },
            ],
          },
        },
      }),
    );
    const saves: Record<string, { x: number; y: number }>[] = [];
    await page.route("**/api/layout*", (route) => {
      saves.push((route.request().postDataJSON() as { layout: Record<string, { x: number; y: number }> }).layout);
      return route.fulfill({ json: {} });
    });
    await page.goto("/?t=token#apm"); // a write token, so the layout is the plan's to save
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await expect(page.locator(".item-node", { hasText: "MCP-1" })).toBeVisible();
    await page.waitForTimeout(800);
    const before = saves.at(-1);
    const savedBefore = saves.length;
    // Each root area's place on the canvas, from the transform React Flow sets on its node, so a pan or zoom can't
    // move it; and its size, for the bounds the satellite must stay out of.
    const rootAreas = ["area:MCP", "area:DATA", "area:VIEW"];
    const canvasBox = (id: string) =>
      page.locator(`.react-flow__node[data-id="${id}"]`).evaluate((node) => {
        const [, x = "0", y = "0"] = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec((node as HTMLElement).style.transform) ?? [];
        return { x: Number(x), y: Number(y), width: (node as HTMLElement).offsetWidth, height: (node as HTMLElement).offsetHeight };
      });
    const placed = async () => Promise.all(rootAreas.map(canvasBox));
    const untickedPlaces = await placed();
    // The box of placeholders for MCP-1's link to the plan, which the tick replaces and the untick brings back.
    const placeholders = await canvasBox("area:elsewhere:sub");

    await page.locator(".project-fab").click();
    await page.locator(".project-menu__row", { hasText: "The sub plan" }).getByRole("checkbox").check();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-nested="true"]')).toHaveCount(1);
    await page.waitForTimeout(800);

    // No root area moved, and the satellite is clear of every one of them.
    expect(await placed()).toEqual(untickedPlaces);
    const satellite = await canvasBox("area:elsewhere:sub");
    for (const box of untickedPlaces) {
      expect(satellite.x >= box.x + box.width || satellite.x + satellite.width <= box.x || satellite.y >= box.y + box.height || satellite.y + satellite.height <= box.y).toBe(true);
    }
    // The root plan has a border round its areas while a plan is ticked, and the satellite is outside that too.
    const frame = await canvasBox("frame:plan");
    for (const box of untickedPlaces) {
      expect(box.x > frame.x && box.y > frame.y && box.x + box.width < frame.x + frame.width && box.y + box.height < frame.y + frame.height).toBe(true);
    }
    expect(satellite.x >= frame.x + frame.width || satellite.y >= frame.y + frame.height).toBe(true);

    // Nothing of it saved: whatever is written after the tick is the layout from before it, the placeholder box for
    // MCP-1's link (`area:elsewhere:sub` before the tick) kept where it was. Compared as sorted entries, since the
    // order a layout's keys come in means nothing.
    const sorted = (layout: Record<string, { x: number; y: number }> | undefined) => JSON.stringify(Object.entries(layout ?? {}).sort());
    expect(saves.slice(savedBefore).every((layout) => sorted(layout) === sorted(before))).toBe(true);

    // Unticked, everything is back as it was: the root areas unmoved, the placeholders' box where its space was held,
    // and still nothing new saved.
    await page.locator(".project-fab").click();
    await page.locator(".project-menu__row", { hasText: "The sub plan" }).getByRole("checkbox").uncheck();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-nested="true"]')).toHaveCount(0);
    await page.waitForTimeout(800);
    expect(await placed()).toEqual(untickedPlaces);
    expect(await canvasBox("area:elsewhere:sub")).toEqual(placeholders);
    await expect(page.locator('.react-flow__node[data-id="frame:plan"]')).toHaveCount(0);
    expect(saves.slice(savedBefore).every((layout) => sorted(layout) === sorted(before))).toBe(true);
  });
});

/**
 * The calendar (`CAL-3`). From a route mock, with dates relative to today, so the items land in the month the
 * calendar opens on whatever day the suite runs.
 */
test.describe("the calendar", () => {
  // Tall enough that four items on one day fit without FullCalendar folding them into "+N more".
  test.use({ viewport: { width: 1280, height: 1400 } });
  const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const DATED = {
    path: "/tmp/dated.yaml",
    store: {
      projects: [
        {
          key: "apm",
          name: "AI PM",
          items: [
            { ref: "CAL-1", area: "CAL", title: "Dates on items", status: "done", due: day(0), body: "Calendar days, not timestamps." },
            { ref: "CAL-3", area: "CAL", title: "The calendar view", status: "in-progress", start: day(0), due: day(1) },
            { ref: "MCP-1", area: "MCP", title: "undated, so not on the calendar", status: "to-do" },
            // Done with no planned date: placed on the day it closed.
            { ref: "CAL-2", area: "CAL", title: "Finished, never planned", status: "done", closed_at: new Date().toISOString() },
          ],
        },
        { key: "spanish", name: "Spanish", items: [{ ref: "GRAM-1", area: "GRAM", title: "the subjunctive", status: "to-do", due: day(0) }] },
      ],
    },
  };

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.route("**/api/store", (route) => route.fulfill({ json: DATED }));
    await page.goto("/#apm");
    await page.getByRole("tab", { name: "calendar" }).click();
    // Finished work hidden, as these were written for, which also makes room: three items on one day at this window
    // size put the third behind FullCalendar's "+1 more". The tests about done items show it again.
    await settings(page, "done");
  });

  test("shows every project by default, and leaves undated items off", async ({ page }) => {
    await expect(page.locator(".cal__event", { hasText: "apm:CAL-3" }).first()).toBeVisible();
    await expect(page.locator(".cal__event", { hasText: "spanish:GRAM-1" })).toBeVisible();
    await expect(page.locator(".cal__event", { hasText: "MCP-1" })).toHaveCount(0);
    await page.screenshot({ path: "test-results/calendar-all.png", fullPage: false });
  });

  test("opens a day on its own from its number, with each item's whole title", async ({ page }) => {
    const today = page.locator(".fc-day-today .fc-daygrid-day-number");
    await today.click();
    await expect(page.locator(".fc-dayGridDay-button")).toHaveClass(/fc-button-active/);
    await expect(page.locator(".fc-dayGridDay-view .cal__event", { hasText: "The calendar view" })).toBeVisible();
  });

  test("offers the days items were filed or changed when nothing has a planned date", async ({ page }) => {
    const filed = new Date().toISOString();
    await page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/undated.yaml",
          store: { projects: [{ key: "apm", name: "AI PM", items: [{ ref: "MCP-1", area: "MCP", title: "undated", status: "to-do", created_at: filed, updated_at: filed }] }] },
        },
      }),
    );
    await page.reload(); // which clears the remembered view, so the calendar is asked for again
    await page.getByRole("tab", { name: "calendar" }).click();
    await page.getByRole("button", { name: "show when items were filed" }).click();
    await expect(page.locator(".cal__event", { hasText: "MCP-1" })).toBeVisible();
    await expect(page.locator(".fc-created-button")).toBeVisible();
  });

  test("places items by the day they were filed, on request", async ({ page }) => {
    // Nothing in this fixture carries a created_at, so asking for it empties the calendar and says why.
    await page.locator(".fc-created-button").click();
    await expect(page.locator(".cal__event")).toHaveCount(0);
    await page.locator(".fc-planned-button").click();
    await expect(page.locator(".cal__event", { hasText: "apm:CAL-3" }).first()).toBeVisible();
  });

  test("keeps the calendar when an item is picked, opening it in the pane, dated or not", async ({ page }) => {
    // The search answered from the fixture, as the server answers it: the hit for the ref typed.
    await page.route("**/api/search?*", (route) => {
      const query = (new URL(route.request().url()).searchParams.get("q") ?? "").toUpperCase();
      const item = DATED.store.projects[0]!.items.find((candidate) => candidate.ref === query);
      const hits = item === undefined ? [] : [{ source: "item", ref: item.ref, id: item.ref, title: item.title, snippet: item.title, audience: null }];
      return route.fulfill({ json: { hits, relaxed: false } });
    });
    for (const ref of ["CAL-3", "MCP-1"]) {
      await page.keyboard.press("/");
      await page.locator(".search__input").fill(ref.toLowerCase());
      await expect(page.locator(".search__hit").first()).toContainText(ref);
      await page.locator(".search__input").press("Enter");
      await expect(page.locator("aside.detail .detail__id")).toHaveText(ref);
      // Still the calendar: the pane is what a pick is for, and switching views is the item menu's.
      await expect(page.getByRole("tab", { name: "calendar" })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(".react-flow")).toHaveCount(0);
    }
  });

  test("keys each project by colour under the calendar, and hides one from its chip", async ({ page }) => {
    const key = page.getByRole("group", { name: "Projects" });
    await expect(key.getByRole("button")).toHaveText(["AI PM", "Spanish"]);
    await key.getByRole("button", { name: "Spanish" }).click();
    await expect(page.locator(".cal__event", { hasText: "GRAM-1" })).toHaveCount(0);
    await expect(page.locator(".cal__event", { hasText: "apm:CAL-3" }).first()).toBeVisible();
    // Coloured by area, as everywhere else, with the project as a stripe down the edge.
    await expect(page.locator(".cal__event", { hasText: "apm:CAL-3" }).first()).toHaveAttribute("data-project", "true");
  });

  test("puts finished work on the day it closed", async ({ page }) => {
    await settings(page, "done");
    await expect(page.locator(".cal__event", { hasText: "apm:CAL-2" })).toBeVisible();
  });

  test("narrows to one project on request", async ({ page }) => {
    await settings(page, "all projects", "done"); // CAL-1 is finished
    await expect(page.locator(".cal__event", { hasText: "CAL-1" })).toBeVisible();
    await expect(page.locator(".cal__event", { hasText: "GRAM-1" })).toHaveCount(0);
    await page.screenshot({ path: "test-results/calendar.png", fullPage: false });
  });

  test("opens an item in the same detail pane, with its dates", async ({ page }) => {
    await settings(page, "done", "to-do"); // CAL-1 is finished; and room for it, by hiding GRAM-1
    await page.locator(".cal__event", { hasText: "CAL-1" }).click();
    await expect(page.locator(".detail__id")).toHaveText("CAL-1");
    await expect(page.locator(".detail")).toContainText("due");
    await expect(page.locator(".detail__doc")).toContainText("Calendar days, not timestamps.");
  });

  test("opens another project's item by switching to it", async ({ page }) => {
    await page.locator(".cal__event", { hasText: "spanish:GRAM-1" }).click();
    await expect(page).toHaveURL(/#spanish\/GRAM-1$/);
    await expect(page.locator(".detail__id")).toHaveText("GRAM-1");
    // Still the calendar: the view is a viewer preference, not a per-project one, so the switch keeps it.
    await expect(page.locator(".cal")).toBeVisible();
  });

  test("says why it is empty when nothing has a date", async ({ page }) => {
    // Areas are per-project, so their chips only appear with the calendar narrowed to one.
    await settings(page, "all projects");
    await settings(page, "CAL"); // hide the dated area, whose chip only appears once narrowed to one project
    await expect(page.locator(".graph__notice")).toContainText("Nothing here has a date yet");
  });

  test("blames the filters, not the dates, when they hid everything (VIEW-71)", async ({ page }) => {
    await settings(page, "all projects");
    await settings(page, "CAL", "MCP"); // every area, so dated items are hidden too
    const notice = page.locator(".graph__notice");
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText("All 4 items are hidden by the view filters");
    await expect(notice).not.toContainText("has a date");
  });
});

test.describe("the layout's memory (VIEW-23.1)", () => {
  test("puts every node back where it was after a reload", async ({ page }) => {
    // Cleared once rather than in an init script, which would run again on the reload and wipe what is tested.
    await page.goto("/#demo");
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    const positions = () =>
      page.locator(".react-flow__node").evaluateAll((nodes) =>
        Object.fromEntries(nodes.map((node) => [node.getAttribute("data-id"), (node as HTMLElement).style.transform])),
      );
    const before = await positions();
    expect(await page.evaluate(() => window.localStorage.getItem("roadmap.layout.v1:demo"))).not.toBeNull();

    await page.reload();
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    expect(await positions()).toEqual(before);
  });
});

test.describe("the map follows the filters (VIEW-23.1)", () => {
  test.beforeEach(async ({ page }) => {
    // Big enough that the fixture's whole map is on screen, so culling (`onlyRenderVisibleElements`) draws every card
    // and the restore tests compare all of them.
    await page.setViewportSize({ width: 2400, height: 1600 });
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#demo");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
  });

  test("closes up around what a filter leaves, and opens back out exactly when it goes", async ({ page }) => {
    const before = await transforms(page);
    const area = areas[0]!;
    await settings(page, area);
    const filtered = await transforms(page);
    // Something visible moved in to fill the space, rather than leaving a hole where the area was.
    expect(Object.keys(filtered).some((id) => filtered[id] !== before[id])).toBe(true);
    await settings(page, area);
    expect(await transforms(page)).toEqual(before);
  });

  test("leaves a dragged card where it was put when a filter comes and goes, with auto layout off (VIEW-79.5)", async ({ page }) => {
    const id = items.find((item) => item.status !== "done")!.ref;
    const dropped = await dragAway(page, id);
    await settings(page, "done");
    await settings(page, "done");
    expect((await transforms(page))[id]).toBe(dropped);
  });

  test("lays the map out afresh when a filter changes, with auto layout on (VIEW-79.5)", async ({ page }) => {
    const id = items.find((item) => item.status !== "done")!.ref;
    const dropped = await dragAway(page, id);
    await settings(page, "auto layout");
    expect((await transforms(page))[id]).toBe(dropped); // switching it on is no change to what is shown
    await settings(page, "done");
    await settings(page, "done");
    expect((await transforms(page))[id]).not.toBe(dropped);
  });

  test("lays the map out afresh when an area is hidden and shown, with auto layout on (VIEW-79.5)", async ({ page }) => {
    const card = items.find((item) => item.status !== "done")!;
    const other = areas.find((key) => key !== card.area)!;
    const dropped = await dragAway(page, card.ref);
    await settings(page, "auto layout");
    await settings(page, other);
    await settings(page, other);
    expect((await transforms(page))[card.ref]).not.toBe(dropped);
  });

  test("lays the map out afresh when an area is folded and opened, with auto layout on (VIEW-79.5)", async ({ page }) => {
    const card = items.find((item) => item.status !== "done")!;
    const other = areas.find((key) => key !== card.area && items.some((item) => item.area === key && item.status !== "done"))!;
    const dropped = await dragAway(page, card.ref);
    await settings(page, "auto layout");
    await page.locator(".area-box__title", { hasText: other }).dblclick();
    await expect(page.locator(".area-box--collapsed")).toHaveCount(1);
    await page.locator(".area-box--collapsed").click();
    await expect(page.locator(".area-box--collapsed")).toHaveCount(0);
    expect((await transforms(page))[card.ref]).not.toBe(dropped);
  });

  // Collapsing an area is the same move as a filter (VIEW-34), so it has to restore the map the same way.
  test("folds an area on a double-click, opens it on a click, and puts the map back exactly", async ({ page }) => {
    // An area with open work, so it is drawn whichever statuses are shown.
    const area = areas.find((key) => items.some((item) => item.area === key && item.status !== "done"))!;
    await expect(page.locator(".area-box--collapsed")).toHaveCount(0); // open by default
    const before = await transforms(page);

    await page.locator(".area-box__title", { hasText: area }).dblclick();
    await expect(page.locator(".area-box--collapsed")).toHaveCount(1);
    const folded = await transforms(page);
    expect(Object.keys(folded).filter((id) => id.startsWith(`${area}-`))).toEqual([]); // its cards are gone

    await page.locator(".area-box--collapsed").click();
    await expect(page.locator(".area-box--collapsed")).toHaveCount(0);
    expect(await transforms(page)).toEqual(before);
  });

  test("collapses and expands every area from the view settings", async ({ page }) => {
    const before = await transforms(page);
    await settings(page, "collapse all");
    await expect(page.locator(".area-box--collapsed").first()).toBeVisible();
    await expect(page.locator(".react-flow__node-item:visible")).toHaveCount(0);
    await settings(page, "expand all");
    await expect(page.locator(".area-box--collapsed")).toHaveCount(0);
    expect(await transforms(page)).toEqual(before);
  });
});

/**
 * The reviewer's PRs, built in as a page (VIEW-74.2): the fixture host loads no reviewer, so `/api/extensions` is
 * stubbed with its package and its server's routes under `/reviews/api/` with the reviewer's own example review.
 */
test.describe("the built-in reviews page", () => {
  const review = JSON.parse(readFileSync(new URL("./fixture/review/review.json", import.meta.url), "utf8")) as unknown;
  const diff = JSON.parse(readFileSync(new URL("./fixture/review/diff.json", import.meta.url), "utf8")) as unknown;
  const TITLE = "Retry a failed request on a server error";

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.route("**/api/extensions", (route) => route.fulfill({ json: [{ label: "reviews", path: "/reviews/" }] }));
    // Anything else the page asks its server is not there, as for a server with no GitHub to ask.
    await page.route((url) => url.pathname.startsWith("/reviews/api/"), (route) => route.fulfill({ status: 404 }));
    await page.route((url) => url.pathname === "/reviews/api/reviews", (route) =>
      // Two, since the reviewer opens the only one there is straight away rather than listing it.
      route.fulfill({ json: { "../reviews.local/example-7/review.json": review, "../reviews.local/example-8/review.json": review } }),
    );
    await page.route((url) => url.pathname === "/reviews/api/diff/example-7", (route) => route.fulfill({ json: diff }));
    await page.route((url) => url.pathname === "/reviews/api/repos", (route) => route.fulfill({ json: { here: null, repos: [] } }));
  });

  test("opens the PR list from its tab, on the viewer's hash, and a review from the list", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/#demo");
    await page.getByRole("tab", { name: "Reviews" }).click();
    await expect(page).toHaveURL(/#demo\/reviews$/);
    await expect(page.getByRole("tab", { name: "graph" })).toHaveAttribute("aria-selected", "false");
    // The list's links are the viewer's own hash. The graph underneath is hidden, nodes and all.
    await expect(page.locator(".react-flow__node-item").first()).toBeHidden();
    await page.getByText("Reviews here").click();
    await page.locator('a[href="#demo/reviews/example-7"]').first().click();
    await expect(page).toHaveURL(/#demo\/reviews\/example-7$/);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    // The sidebar stays: the views are a click away.
    await expect(page.getByRole("tab", { name: "graph" })).toBeVisible();
  });

  test("keeps the viewer's own styles while it shows", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/#demo");
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const before = await background();
    await page.goto("/#demo/reviews/example-7");
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    expect(await background()).toBe(before);
  });

  test("goes back to the review, at its place, from a view the browser's back leaves", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await page.goto("/#demo/reviews/example-7");
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 400));
    // Where the reader is is kept once scrolling settles.
    await page.waitForTimeout(300);
    const left = await page.evaluate(() => window.scrollY);
    expect(left).toBeGreaterThan(300);

    await page.getByRole("tab", { name: "graph" }).click();
    await expect(page).toHaveURL(/#demo$/);
    await expect(page.locator(".react-flow__node-item").first()).toBeVisible();
    expect(await page.evaluate(() => window.scrollY)).toBeLessThan(left);

    await page.goBack();
    await expect(page.getByRole("heading", { name: TITLE })).toBeAttached();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(left - 60);
  });

  test("stays shown, at its review, when the project is switched", async ({ page }) => {
    // A phone's toolbar picker: on a wide screen the switcher floats over the views, which the page hides.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/#demo/reviews/example-7");
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    // The header's PR number is a link to the PR.
    await expect(page.getByRole("link", { name: "#7", exact: true })).toHaveAttribute("href", "https://github.com/example/app/pull/7");
    await page.getByLabel("Project").selectOption("other");
    await expect(page).toHaveURL(/#other\/reviews\/example-7$/);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  });

  test("its tab goes back to the review last open", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/#demo/reviews/example-7");
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await page.getByRole("tab", { name: "board" }).click();
    await expect(page.getByRole("grid", { name: "Board" })).toBeVisible();
    await page.getByRole("tab", { name: "Reviews" }).click();
    await expect(page).toHaveURL(/#demo\/reviews\/example-7$/);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    // Clicked again over a review, it goes to the list, and back returns to the review.
    await page.getByRole("tab", { name: "Reviews" }).click();
    await expect(page).toHaveURL(/#demo\/reviews$/);
    await expect(page.getByRole("heading", { name: TITLE })).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(/#demo\/reviews\/example-7$/);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  });

  /** A store with an agreed order, since the demo fixture has none and an empty Next list only says how to fill it. */
  const withNext = (page: Page) =>
    page.route("**/api/store", (route) =>
      route.fulfill({
        json: {
          path: "/tmp/one.yaml",
          store: {
            projects: [
              {
                key: "apm",
                name: "AI PM",
                next: ["MCP-2", "MCP-1"],
                items: [
                  { ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do" },
                  { ref: "MCP-2", area: "MCP", title: "the tool boundary", status: "in-progress" },
                ],
              },
            ],
          },
        },
      }),
    );
  const nextPane = (page: Page) => page.locator('aside.detail[aria-label="Next"]');
  /** The pane over a page is docked whatever view is under it, so the page ends where the pane begins rather than
   *  running on under it, and the pane runs the window's full height, pinned while the page scrolls. */
  const expectDockedBeside = async (page: Page) => {
    const shown = (await page.locator(".host-page").boundingBox())!;
    const pane = (await page.locator(".pane").boundingBox())!;
    expect(Math.abs(shown.x + shown.width - pane.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(pane.height - page.viewportSize()!.height)).toBeLessThanOrEqual(1);
  };

  test("keeps a Next list open over its page, and a row opens its item beside the page rather than leaving it", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await withNext(page);
    await page.goto("/#apm");
    await page.locator(".topbar .toolbtn", { hasText: "next" }).click();
    await expect(nextPane(page).locator(".next-tile__main")).toHaveCount(2);
    await page.getByRole("tab", { name: "Reviews" }).click();
    await expect(page.locator(".host-page")).toBeVisible();
    await expect(nextPane(page)).toBeVisible();
    await expectDockedBeside(page);

    await nextPane(page).locator(".next-tile__main").first().click();
    await expect(page.locator(".detail__id")).toHaveText("MCP-2");
    await expect(page.locator(".host-page")).toBeVisible();
    await expect(page.getByRole("tab", { name: "graph" })).toHaveAttribute("aria-selected", "false");
  });

  test("goes narrow when a pane leaves it too little width, whatever the window's, and its tree opens beside the pane", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await withNext(page);
    await page.goto("/#apm/reviews/example-7");
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    const treeButton = page.locator(".reviewer-scope .tree-button");
    await expect(treeButton).toBeHidden();

    await page.getByTitle("The order agreed with set_next").click();
    await expectDockedBeside(page);
    // The app's own width is under its narrow breakpoint now, though the window's is not.
    await expect(treeButton).toBeVisible();
    await treeButton.click();
    const tree = (await page.locator(".reviewer-scope .tree").boundingBox())!;
    const pane = (await page.locator(".pane").boundingBox())!;
    expect(tree.x + tree.width).toBeLessThanOrEqual(pane.x + 1);
    // The backdrop dims the app and nothing else: it starts at the app's left edge and stops at the pane, which stays
    // undimmed and clickable while the tree is open.
    const scope = (await page.locator(".reviewer-scope").boundingBox())!;
    const backdrop = (await page.locator(".reviewer-scope .tree-backdrop").boundingBox())!;
    expect(Math.abs(backdrop.x - scope.x)).toBeLessThanOrEqual(1);
    expect(backdrop.x + backdrop.width).toBeLessThanOrEqual(pane.x + 1);
  });

  test("keeps the Next pane as it was left on every view and over the page, and a row from it opens beside the page", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await withNext(page);
    await page.goto("/#apm");
    await page.getByRole("tab", { name: "board" }).click();
    await expect(nextPane(page)).toHaveCount(0);
    // Opened on the board, it stays open wherever the reader goes, the board included.
    await page.getByTitle("The order agreed with set_next").click();
    await expect(nextPane(page).locator(".next-tile__main")).toHaveCount(2);
    for (const tab of ["graph", "board", "Reviews"]) {
      await page.getByRole("tab", { name: tab }).click();
      await expect(nextPane(page)).toBeVisible();
    }
    await expectDockedBeside(page);
    await nextPane(page).locator(".next-tile__main").first().click();
    await expect(page.locator(".detail__id")).toHaveText("MCP-2");
    await expect(page.locator(".host-page")).toBeVisible();

    // Closed over the page, it stays closed on the board too.
    await page.getByRole("button", { name: "Back to Next" }).click();
    await nextPane(page).getByRole("button", { name: "Close" }).click();
    await page.getByRole("tab", { name: "board" }).click();
    await expect(nextPane(page)).toHaveCount(0);
  });

  test("is a tab in the bottom bar on a phone, showing its page the same way", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/#demo");
    await page.getByRole("tablist", { name: "View" }).getByRole("tab", { name: "Reviews" }).click();
    await expect(page.locator(".host-page")).toBeVisible();
  });

  test("has no tab where the host serves no reviewer", async ({ page }) => {
    await page.route("**/api/extensions", (route) => route.fulfill({ json: [] }));
    await page.goto("/#demo");
    await expect(page.getByRole("tab", { name: "graph" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Reviews" })).toHaveCount(0);
  });

  test("shows the view for a link to a review on a host that serves no reviewer", async ({ page }) => {
    await page.route("**/api/extensions", (route) => route.fulfill({ json: [] }));
    await page.goto("/#demo/reviews/example-7");
    // The page is dropped from the hash rather than drawn empty over a hidden graph.
    await expect(page).toHaveURL(/#demo$/);
    await expect(page.locator(".app")).not.toHaveAttribute("data-page");
    await expect(page.locator(".react-flow__node-item").first()).toBeVisible();
    await expect(page.getByText("Reviews here")).toHaveCount(0);
  });
});

test.describe("on a phone (VIEW-58)", () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test("puts the view tabs in a bar along the bottom, and they still switch", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#demo");
    const tabs = page.getByRole("tablist", { name: "View" });
    const bar = (await tabs.boundingBox())!;
    expect(bar.y + bar.height).toBeGreaterThan(780); // at the foot of the screen, not in the header
    expect(bar.width).toBeGreaterThan(380);
    await tabs.getByRole("tab", { name: "board" }).click();
    await expect(page.getByRole("grid", { name: "Board" })).toBeVisible();
  });
});

test("has the sidebar anywhere wider than a phone, and the phone layout from 640px down, with nothing between", async ({ page }) => {
  // There was a third layout, the toolbar across the top without the rest of the phone's, for windows of 641 to 700px.
  await page.setViewportSize({ width: 680, height: 800 });
  await page.goto("/#demo");
  await expect(page.locator(".app")).toHaveAttribute("data-sidebar", "true");
  const tabs = page.getByRole("tablist", { name: "View" });
  expect((await tabs.boundingBox())!.y).toBeLessThan(400); // in the sidebar, not along the foot

  await page.setViewportSize({ width: 640, height: 800 });
  await expect(page.locator(".app")).toHaveAttribute("data-sidebar", "false");
  await expect.poll(async () => (await tabs.boundingBox())!.y).toBeGreaterThan(700);
});

test.describe("moving cards (VIEW-41, VIEW-54)", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#demo");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
  });

  const drag = async (page: Page, id: string) => {
    const node = page.locator(`.react-flow__node[data-id="${id}"]`);
    const box = (await node.boundingBox())!;
    const before = await node.evaluate((element) => (element as HTMLElement).style.transform);
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 10, box.y + 160, { steps: 10 });
    await page.mouse.up();
    return { before, after: await node.evaluate((element) => (element as HTMLElement).style.transform) };
  };

  test("leaves a card where it is outside move mode, even once it is selected", async ({ page }) => {
    const id = (await page.locator(".react-flow__node-item:visible").first().getAttribute("data-id"))!;
    const unselected = await drag(page, id);
    expect(unselected.after).toBe(unselected.before);
    await page.locator(`.react-flow__node[data-id="${id}"]`).click();
    const selected = await drag(page, id);
    expect(selected.after).toBe(selected.before);
  });

  test("moves a card in move mode, and Escape leaves it", async ({ page }) => {
    const id = (await page.locator(".react-flow__node-item:visible").first().getAttribute("data-id"))!;
    await page.getByRole("button", { name: "Move", exact: true }).click();
    const moved = await drag(page, id);
    expect(moved.after).not.toBe(moved.before);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Move", exact: true })).toHaveAttribute("aria-pressed", "false");
    const after = await drag(page, id);
    expect(after.after).toBe(after.before);
  });

  test("keeps the controls 4px into the bottom right corner, over React Flow's credit, with the minimap 4px to their left", async ({ page }) => {
    const box = (selector: string) => page.locator(selector).evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect);
    const [canvas, controls, minimap, credit] = await Promise.all([
      box(".react-flow"),
      box(".react-flow__controls"),
      box(".react-flow__minimap"),
      box(".react-flow__attribution"),
    ]);
    // The credit in the very corner, the controls and minimap standing 4px above it.
    expect(canvas.right - credit.right).toBeCloseTo(0, 0);
    expect(canvas.bottom - credit.bottom).toBeCloseTo(0, 0);
    expect(canvas.right - controls.right).toBeCloseTo(4, 0);
    expect(credit.top - controls.bottom).toBeCloseTo(4, 0);
    expect(controls.left - minimap.right).toBeCloseTo(4, 0);
    expect(credit.top - minimap.bottom).toBeCloseTo(4, 0);
  });

  test("hides and shows the minimap on request, and remembers it", async ({ page }) => {
    await expect(page.locator(".react-flow__minimap")).toBeVisible();
    await page.getByLabel("Hide the minimap").click();
    await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
    // Remembered: read back from storage rather than across a reload, which this suite's init script clears. Per
    // screen size, so hiding it here (a desktop width) says nothing about a phone, and the reverse.
    expect(await page.evaluate(() => window.localStorage.getItem("attraverso.minimap.wide"))).toBe("hidden");
    expect(await page.evaluate(() => window.localStorage.getItem("attraverso.minimap.narrow"))).toBeNull();
    await page.getByLabel("Show the minimap").click();
    await expect(page.locator(".react-flow__minimap")).toBeVisible();
  });

  test("opens with the minimap on a wide screen even after it was hidden on a narrow one", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("attraverso.minimap.narrow", "hidden"));
    await page.reload();
    await expect(page.locator(".react-flow__minimap")).toBeVisible();
  });

  test("zooms out far enough to see the whole map", async ({ page }) => {
    // The floor used to be 0.2, too close for a plan of a few hundred items to fit on screen.
    const pane = (await page.locator(".react-flow").boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    for (let step = 0; step < 40; step++) await page.mouse.wheel(0, 400);
    await page.waitForTimeout(300);
    const scale = await page.locator(".react-flow__viewport").evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a);
    expect(scale).toBeLessThan(0.1);
  });
});

test.describe("context items (CTX-19.2)", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
  });

  test("has no pane or button of its own: context items are items", async ({ page }) => {
    await page.goto("/#demo");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await expect(page.locator(".toolbtn", { hasText: "context" })).toHaveCount(0);
    await expect(page.locator(".next-fab", { hasText: "Context" })).toHaveCount(0);
  });
});

test.describe("resetting the layout from the graph's controls", () => {
  test("asks beside the button, and does nothing when declined", async ({ page }) => {
    let dialogs = 0;
    page.on("dialog", (dialog) => {
      dialogs++;
      void dialog.dismiss();
    });
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#demo");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    const controls = page.locator(".react-flow__controls");
    const confirm = controls.getByRole("group", { name: "Reset layout?" });
    await controls.getByRole("button", { name: "Reset layout" }).click();
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);

    await controls.getByRole("button", { name: "Reset layout" }).click();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);

    await controls.getByRole("button", { name: "Reset layout" }).click();
    await confirm.getByRole("button", { name: "Reset" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    expect(dialogs).toBe(0); // no browser dialog, the popover alone
  });
});

test.describe("searching the plan (VIEW-25)", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#demo");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
  });

  const box = (page: Page) => page.locator(".search__input");
  const hits = (page: Page) => page.locator(".search__hit");

  test("finds an item as it is typed, and picking it selects it on the graph", async ({ page }) => {
    await page.keyboard.press("/");
    await box(page).fill("stdi"); // "stdio", still being typed
    await expect(hits(page).first()).toContainText("Serve the tools over stdio");
    await box(page).press("Enter");
    await expect(page.locator(".search")).toHaveCount(0);
    await expect(page.locator("aside.detail .detail__title")).toHaveText("Serve the tools over stdio");
    // Back to the search as it was left, query and all.
    await page.getByRole("button", { name: "Back to Search" }).click();
    await expect(box(page)).toHaveValue("stdi");
    await expect(hits(page).first()).toContainText("Serve the tools over stdio");
  });

  test("goes straight to an item when a ref is typed", async ({ page }) => {
    await page.locator('.toolbtn[aria-label="Search"]').click();
    await box(page).fill("view-1.2");
    await expect(hits(page).first()).toContainText("VIEW-1.2");
  });

  test("marks a hit the filters hide, and centres it when picked without zooming", async ({ page }) => {
    // PLAT-1 is done, so hiding finished work hides it.
    await settings(page, "done");
    await expect(page.locator('.react-flow__node[data-id="PLAT-1"]')).toHaveCount(0);
    const scale = () => page.locator(".react-flow__viewport").evaluate((viewport) => /scale\(([\d.]+)\)/.exec((viewport as HTMLElement).style.transform)?.[1]);
    await page.keyboard.press("ControlOrMeta+k");
    await box(page).fill("scaffold");
    await expect(hits(page).first().locator(".search__hidden")).toHaveText("hidden");
    const before = await scale();
    await hits(page).first().click();
    // Mid-flight too, since a pan that zoomed out and back would end at the same zoom.
    await page.waitForTimeout(150);
    expect(await scale()).toBe(before);
    await expect(page.locator("aside.detail .detail__title")).toHaveText("Scaffold the repo");
    // Brought to the middle at the zoom it was at, not zoomed to.
    await expect(page.locator('.react-flow__node[data-id="PLAT-1"]')).toBeInViewport();
    expect(await scale()).toBe(before);
  });

  test("opens a context item from a hit in it", async ({ page }) => {
    await page.keyboard.press("/");
    await box(page).fill("demo pla");
    await hits(page).filter({ hasText: "Goals" }).first().click();
    // A context item is an item (CTX-19.2), so its hit opens it in the item pane like any other.
    await expect(page.locator("aside.detail .detail__title")).toHaveText("Goals");
  });
});

test.describe("live refresh (VIEW-7)", () => {
  test("shows a change made elsewhere without a reload, and keeps the open item", async ({ page }) => {
    // Faked, so the test controls when the plan "changes": the version moves once, and the plan with it.
    let version = "v1";
    const plan = (title: string) => ({
      path: "/tmp/live.yaml",
      store: {
        projects: [
          {
            key: "apm",
            name: "AI PM",
            items: [
              { ref: "MCP-1", area: "MCP", title, status: "to-do", body: "prose" },
              { ref: "MCP-2", area: "MCP", title: "the tool boundary", status: "to-do" },
            ],
          },
        ],
      },
    });
    let current = plan("the stdio server");
    await page.route("**/api/store", (route) => route.fulfill({ json: current }));
    // The change stream, faked as one event per connection: each response ends, and EventSource reconnects after
    // the `retry` it was given, hearing the current token again - the same as a real stream announcing it.
    await page.route("**/api/changes", (route) =>
      route.fulfill({ contentType: "text/event-stream", body: `retry: 100\nevent: version\ndata: ${version}\n\n` }),
    );
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#apm/MCP-2");
    await expect(page.locator(".react-flow__node-item", { hasText: "the stdio server" })).toBeVisible();
    await expect(page.locator("aside.detail .detail__title")).toHaveText("the tool boundary");
    // A marker on the window: a full page reload would wipe it, an in-place refresh does not.
    await page.evaluate(() => ((window as unknown as { marker: number }).marker = 1));

    current = plan("renamed by Claude");
    version = "v2";
    await expect(page.locator(".react-flow__node-item", { hasText: "renamed by Claude" })).toBeVisible({ timeout: 10_000 });
    await expect(page.locator("aside.detail .detail__title")).toHaveText("the tool boundary");
    expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(1);
  });

  test("lays the map out afresh when an item is added, not when one is only edited, with auto layout on (VIEW-79.5)", async ({ page }) => {
    let version = "v1";
    let items = [
      { ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do" },
      { ref: "MCP-2", area: "MCP", title: "the tool boundary", status: "to-do" },
      { ref: "DATA-1", area: "DATA", title: "the schema", status: "to-do" },
    ];
    await page.route("**/api/store", (route) =>
      route.fulfill({ json: { path: "/tmp/live.yaml", store: { projects: [{ key: "apm", name: "AI PM", items }] } } }),
    );
    await page.route("**/api/changes", (route) =>
      route.fulfill({ contentType: "text/event-stream", body: `retry: 100\nevent: version\ndata: ${version}\n\n` }),
    );
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#apm");
    await expect(page.locator(".react-flow__node-item").first()).toBeVisible();
    const dropped = await dragAway(page, "MCP-1");
    await settings(page, "auto layout");

    items = items.map((item) => (item.ref === "MCP-2" ? { ...item, title: "renamed by Claude" } : item));
    version = "v2";
    await expect(page.locator(".react-flow__node-item", { hasText: "renamed by Claude" })).toBeVisible({ timeout: 10_000 });
    expect((await transforms(page))["MCP-1"]).toBe(dropped);

    items = [...items, { ref: "MCP-3", area: "MCP", title: "a new item", status: "to-do" }];
    version = "v3";
    await expect(page.locator(".react-flow__node-item", { hasText: "a new item" })).toBeVisible({ timeout: 10_000 });
    expect((await transforms(page))["MCP-1"]).not.toBe(dropped);
  });

  test("adopts a layout changed on disk rather than saving its own back over it", async ({ page }) => {
    // A `git stash` that moves only the map: before this, the page kept its own positions and saved them straight
    // back, so the stash was undone a moment later and `git stash pop` conflicted.
    let version = "v1";
    let layout: Record<string, string> | undefined;
    const saves: Record<string, { x: number; y: number }>[] = [];
    const items = [
      { ref: "MCP-1", area: "MCP", title: "the stdio server", status: "to-do" },
      { ref: "MCP-2", area: "MCP", title: "the tool boundary", status: "to-do", deps: ["MCP-1"] },
      { ref: "DATA-1", area: "DATA", title: "the schema", status: "to-do" },
    ];
    await page.route("**/api/store", (route) =>
      route.fulfill({ json: { path: "/tmp/live.yaml", store: { projects: [{ key: "apm", name: "AI PM", items, ...(layout && { layout }) }] } } }),
    );
    await page.route("**/api/changes", (route) =>
      route.fulfill({ contentType: "text/event-stream", body: `retry: 100\nevent: version\ndata: ${version}\n\n` }),
    );
    await page.route("**/api/layout*", (route) => {
      saves.push((route.request().postDataJSON() as { layout: Record<string, { x: number; y: number }> }).layout);
      return route.fulfill({ json: {} });
    });
    await page.addInitScript(() => window.localStorage.clear());
    const toFile = (memory: Record<string, { x: number; y: number }>) => Object.fromEntries(Object.entries(memory).map(([id, at]) => [id, `${at.x},${at.y}`]));
    const frame = page.locator('.react-flow__node[data-id="area:DATA"]');
    const position = () => frame.evaluate((element) => (element as HTMLElement).style.transform);

    // First, a layout as the page itself would save it with DATA above MCP: the arranger's own output, as a
    // stashed layout file is, rather than one invented here, which the arranger would tidy and save.
    layout = { "area:DATA": "0,0", "area:MCP": "0,400" };
    await page.goto("/?t=token#apm"); // a write token, so the layout is the plan's to save, as on the MCP server's host
    await expect(frame).toBeVisible();
    await page.waitForTimeout(800);
    const dataFirst = toFile(saves.at(-1)!);

    // Then the page as it is opened today, laid out afresh with MCP first.
    layout = undefined;
    version = "v0";
    await page.reload();
    await expect(frame).toBeVisible();
    await page.waitForTimeout(800);
    const before = await position();
    const savedBefore = saves.length;

    // The file changes under it, as a `git stash` would change it.
    layout = dataFirst;
    version = "v1";
    await expect.poll(position).not.toBe(before);
    await page.waitForTimeout(800); // longer than the save's coalescing delay
    expect(saves.length).toBe(savedBefore);
  });

  test("asks a host without the stream once, and never again", async ({ page, allowConsole }) => {
    // An older local server, from before the stream: one failed request, then nothing.
    allowConsole(/404 \(Not Found\) \(http:\/\/localhost:\d+\/api\/changes\)/);
    let asked = 0;
    await page.route("**/api/changes", (route) => {
      asked++;
      return route.fulfill({ status: 404, json: { error: "no such route" } });
    });
    await page.goto("/#demo");
    await expect(page.locator(".item-node").first()).toBeVisible();
    await page.waitForTimeout(1500);
    expect(asked).toBe(1);
  });
});

test.describe("an item's comments in the pane (VIEW-5, VIEW-29)", () => {
  test("loads the item when it is opened, and shows its comments last, Claude's folded", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    // Its body and comments come from `/api/item`, not the page load: the bulk feed no longer carries them.
    let itemFetched = false;
    page.on("request", (request) => {
      if (request.url().includes("/api/item?")) itemFetched = true;
    });
    await page.goto("/#demo/VIEW-1.2");
    const pane = page.locator("aside.detail");
    await expect(pane.locator(".detail__title")).toHaveText("Show an item's prose");

    const comments = pane.locator(".section", { hasText: "Comments" });
    await expect(comments.locator(".section__count")).toHaveText("2");
    // Folded to start with, its count showing on the heading; one click opens it, and it stays open from item to item.
    await expect(comments.locator(".comment")).toHaveCount(0);
    await comments.getByRole("button", { name: /Comments/ }).click();
    await expect(comments.locator(".comment")).toHaveCount(1);
    await expect(comments.locator(".comment")).toContainText("Moved to the pane");
    await expect(comments.locator(".comment__meta")).toContainText(/20\d\d, \d\d:\d\d/); // to the minute, not only its day (VIEW-93)

    await comments.getByRole("button", { name: "Show Claude's note" }).click();
    await expect(comments.locator(".comment")).toHaveCount(2);
    // Newest first, so Claude's later note leads, rendered as markdown.
    await expect(comments.locator(".comment").first().locator("strong")).toHaveText("bold");
    expect(itemFetched).toBe(true);
  });
});

test.describe("source references in the pane (CTX-13)", () => {
  test("shows a claim's references as numbers, and its sources and highlight on a click", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#demo/PLAT-1");
    const doc = page.locator(".detail__doc");
    await expect(doc).toContainText("A TypeScript project with vite");

    // Numbered in reading order; the stored pointer never shows.
    // The second claim was edited after its source, so its number asks the question without a click: [2?].
    await expect(doc.locator(".ref-link")).toHaveText(["[1]", "[2?]"]);
    await expect(doc.locator('.ref-link[data-doubt="true"]')).toHaveAttribute("title", /changed since its source/);
    await expect(doc).not.toContainText("[ref ");

    // The words a reference stands behind, as the page has highlighted them (the CSS Custom Highlight API).
    const highlighted = () =>
      page.evaluate(() => {
        const highlight = CSS.highlights.get("ref-claim");
        return highlight === undefined ? null : [...highlight].map((range) => range.toString()).join("");
      });

    // The first still reads as its source vouched for: the source, no "changed" note, and exactly its own words lit.
    const first = doc.locator(".ref-link", { hasText: "[1]" });
    await first.click();
    const panel = page.locator(".refs-panel");
    await expect(panel).toContainText("docs");
    await expect(panel).toContainText("package.json");
    await expect(panel.locator(".refs-panel__changed")).toHaveCount(0);
    expect(await highlighted()).toBe("A TypeScript project with vite, vitest and one verify");
    // Focus moves into it, and the reference says it is open.
    await expect(panel.locator(".refs-panel__close")).toBeFocused();
    await expect(first).toHaveAttribute("aria-expanded", "true");

    // Beside the reference it explains, not at the end of the body: it opens just under the number's line.
    const link = (await first.boundingBox())!;
    const box = (await panel.boundingBox())!;
    expect(box.y).toBeGreaterThan(link.y);
    expect(box.y - (link.y + link.height)).toBeLessThan(24);

    // The second was edited after its source: it says so, quoting what the source vouched for, and its highlight
    // starts after the first reference rather than at the paragraph's start. Escape first: an open popover covers
    // the line beneath its reference, as a popover does.
    await page.keyboard.press("Escape");
    await doc.locator(".ref-link", { hasText: "[2?]" }).click();
    await expect(panel).toContainText("we are on node 20");
    await expect(panel.locator(".refs-panel__changed")).toContainText("The node version is 20");
    expect(await highlighted()).toBe("The node version is 22");

    // And closes again, on its button or on Escape, taking the highlight with it.
    await panel.locator(".refs-panel__close").click();
    await expect(page.locator(".refs-panel")).toHaveCount(0);
    expect(await highlighted()).toBeNull();
    await first.click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".refs-panel")).toHaveCount(0);
    // Escape hands focus back to the reference that opened it, so the keyboard carries on from there.
    await expect(first).toBeFocused();
  });

  test("shows a context item's references the same way", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto("/#demo/ABOUT-1");
    const doc = page.locator(".detail__doc");
    await expect(doc.locator(".ref-link")).toHaveText(["[1]"]);
    await doc.locator(".ref-link").click();
    await expect(page.locator(".refs-panel")).toContainText("e2e/fixture/build.ts");
  });
});

test.describe("a newer release (VIEW-82)", () => {
  const notice = { installed: "1.0.0-alpha.4", latest: "1.0.0" };

  test("says which version is out and which is installed, and stays away once turned down", async ({ page }) => {
    await page.route("**/api/update", (route) => route.fulfill({ json: notice }));
    await page.goto("/#demo");
    const toast = page.getByRole("status", { name: "A newer attraverso" });
    await expect(toast).toContainText("Attraverso 1.0.0 available, update here.");
    await expect(toast).toContainText("Current version: 1.0.0-alpha.4");
    await expect(toast.getByRole("link", { name: "here" })).toHaveAttribute("href", "https://www.npmjs.com/package/attraverso");

    await toast.getByRole("button", { name: "Don't show again" }).click();
    await expect(toast).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await expect(toast).toHaveCount(0);

    // A newer release than the one turned down is told again.
    await page.route("**/api/update", (route) => route.fulfill({ json: { ...notice, latest: "1.0.1" } }));
    await page.reload();
    await expect(toast).toContainText("Attraverso 1.0.1 available");
  });

  test("closes for this page only", async ({ page }) => {
    await page.route("**/api/update", (route) => route.fulfill({ json: notice }));
    await page.goto("/#demo");
    const toast = page.getByRole("status", { name: "A newer attraverso" });
    await toast.getByRole("button", { name: "Close" }).click();
    await expect(toast).toHaveCount(0);
    await page.reload();
    await expect(toast).toContainText("Attraverso 1.0.0 available");
  });

  test("shows nothing when the host has no notice", async ({ page }) => {
    await page.route("**/api/update", (route) => route.fulfill({ json: null }));
    await page.goto("/#demo");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await expect(page.locator(".update-toast")).toHaveCount(0);
  });
});
