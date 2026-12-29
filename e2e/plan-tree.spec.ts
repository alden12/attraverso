import type { Page } from "@playwright/test";
import { expect, test } from "./console";
import { answerItemsFromServedStore } from "./stubbedStore";

/** The Plan tab (`DIST-28.1`): the tree in a real browser, where focus, scrolling and the pane beside it are. */
const item = (ref: string, status = "to-do") => ({ ref, area: ref.split("-")[0]!, title: `the ${ref} work`, status, parent: ref.includes(".") ? ref.slice(0, ref.lastIndexOf(".")) : null });
const PLANS = {
  path: "/tmp/repo/attraverso.yaml",
  nesting: { sub: "apm" },
  store: {
    projects: [
      {
        key: "apm",
        name: "AI PM",
        areas: [{ key: "MCP", name: "Server, its tools and what each one tells an agent" }],
        items: [item("MCP-1"), item("MCP-1.1"), item("MCP-1.2", "done"), item("MCP-2", "done"), ...Array.from({ length: 60 }, (_, at) => item(`VIEW-${at + 1}`))],
      },
      { key: "sub", name: "The sub plan", items: [item("SUB-1"), item("SUB-2", "done")] },
    ],
  },
};
const row = (page: Page, name: string | RegExp) => page.getByRole("tree", { name: "Plan" }).getByRole("treeitem", { name });

test.beforeEach(async ({ page }) => {
  await answerItemsFromServedStore(page);
  await page.route("**/api/store", (route) => route.fulfill({ json: PLANS }));
  await page.goto("/#apm");
  await page.getByRole("tab", { name: "plan" }).click();
});

test("unfolds to an item, opens it in the pane, and keeps what was unfolded over a reload", async ({ page }) => {
  await expect(page.getByRole("treeitem")).toHaveCount(4); // the project, the nested plan and two areas
  await expect(row(page, /agent MCP 2 open/)).toBeVisible(); // a named area's key, for matching to refs
  await expect(row(page, /^VIEW 60 open/)).toBeVisible(); // once, where it is the name
  await row(page, /Server/).click();
  await expect(row(page, /MCP-1 /)).toBeVisible();
  await expect(row(page, /\+1 item done/)).toBeVisible();
  await row(page, /MCP-1 /).getByRole("button").click();
  await expect(page.locator(".detail__title")).toHaveText("the MCP-1 work");
  await expect(row(page, /MCP-1 /)).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(row(page, /MCP-1 /)).toBeVisible();
});

test("opens a nested plan's item by switching to its project, with the tree as it was", async ({ page }) => {
  await row(page, "The sub plan").click();
  await row(page, /SUB 1 open/).click();
  await row(page, /SUB-1/).getByRole("button").click();
  await expect(page).toHaveURL(/#sub\/SUB-1$/);
  await expect(page.locator(".detail__title")).toHaveText("the SUB-1 work");
  await expect(row(page, /SUB-1/)).toHaveAttribute("aria-selected", "true");
});

/** Everything unfolded that makes the tree longer than the page, with the nested plan (which comes first) below its top. */
async function longTree(page: Page) {
  await page.setViewportSize({ width: 1200, height: 400 });
  await row(page, /^VIEW 60 open/).click();
  await row(page, "The sub plan").click();
  await row(page, /SUB 1 open/).click();
  await page.locator(".plan-tree").evaluate((tree) => tree.scrollTo({ top: 40 }));
}
const scrolled = (page: Page) => page.locator(".plan-tree").evaluate((tree) => tree.scrollTop);

test("keeps its scroll, its hidden statuses and the keyboard's place when another plan's item switches project", async ({ page }) => {
  await longTree(page);
  await page.locator('.toolbtn[aria-label="Settings"]').click();
  await page.locator(".settings .chip", { hasText: "Done" }).first().click();
  await expect(row(page, /SUB-1/)).toBeVisible();
  await expect(row(page, /\+1 item done/)).toHaveCount(0);
  const before = await scrolled(page);
  expect(before).toBeGreaterThan(0);
  await row(page, /SUB-1/).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#sub\/SUB-1$/);
  await expect(page.locator(".detail__title")).toHaveText("the SUB-1 work");
  await expect(row(page, /SUB-1/)).toBeFocused();
  expect(await scrolled(page)).toBe(before);
  await expect(row(page, /\+1 item done/)).toHaveCount(0);
  await page.keyboard.press("ArrowUp"); // the arrows carry on from there
  await expect(row(page, /SUB 1 open/)).toBeFocused();
});

test("keeps its scroll when another plan's area is opened, and hands its place over once", async ({ page }) => {
  await longTree(page);
  const before = await scrolled(page);
  await row(page, /SUB 1 open/).getByRole("button", { name: "About SUB" }).click();
  await expect(page).toHaveURL(/#sub$/);
  await expect(page.getByRole("complementary", { name: "Area SUB" })).toBeVisible();
  expect(await scrolled(page)).toBe(before);
  // Leaving the tab and coming back is a fresh tree, not the hand-over again.
  await page.getByRole("tab", { name: "board" }).click();
  await page.getByRole("tab", { name: "plan" }).click();
  await expect(row(page, "AI PM")).toBeVisible();
  expect(await scrolled(page)).toBe(0);
});

test("moves, folds and opens with the keyboard, as one stop for Tab", async ({ page }) => {
  await expect(page.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
  await row(page, "AI PM").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(row(page, /Server/)).toBeFocused();
  await page.keyboard.press("ArrowRight"); // unfolds
  await page.keyboard.press("ArrowRight"); // goes in
  await expect(row(page, /MCP-1 /)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".detail__title")).toHaveText("the MCP-1 work");
  await page.keyboard.press("ArrowLeft"); // out, to its area
  await page.keyboard.press("ArrowLeft"); // folds it
  await expect(row(page, /Server/)).toHaveAttribute("aria-expanded", "false");
});

test("shows an item opened from search where it sits, however deep or far down", async ({ page }) => {
  await page.goto("/#apm/MCP-1.2");
  await expect(row(page, /MCP-1\.2/)).toBeInViewport();
  await page.goto("/#apm/VIEW-55");
  await expect(row(page, /VIEW-55/)).toBeInViewport();
});

test("unfolds to an item's link on a fresh load, with nothing unfolded before", async ({ page }) => {
  await page.goto("about:blank"); // or only the hash changes, on the page already there
  await page.goto("/#apm/MCP-1.1");
  await expect(row(page, /MCP-1\.1/)).toBeInViewport();
});

test("shows the open item again when asked, its area folded or its status hidden since", async ({ page }) => {
  await page.goto("/#apm/MCP-1.2");
  await row(page, /Server/).click();
  await expect(row(page, /MCP-1\.2/)).toHaveCount(0);
  const showInPlan = async () => {
    await page.getByRole("button", { name: "Show this item in" }).click();
    await page.getByRole("menuitem", { name: "Show in the plan" }).click();
    await expect(row(page, /MCP-1\.2/)).toBeInViewport();
  };
  await showInPlan();
  await row(page, /Server/).click(); // folds again after, rather than being held open
  await expect(row(page, /MCP-1\.2/)).toHaveCount(0);
  await page.locator('.toolbtn[aria-label="Settings"]').click();
  await page.locator(".settings .chip", { hasText: "Done" }).first().click();
  await page.goto("/#apm/MCP-1");
  await page.goto("/#apm/MCP-1.2");
  await showInPlan();
});

test("opens an area from its row's button, another plan's too, and its pane goes on to the graph", async ({ page }) => {
  const about = (name: string) => page.getByRole("button", { name: `About ${name}` });
  await expect(about("Server")).toHaveCSS("opacity", "0");
  await row(page, /Server/).hover();
  await expect(about("Server")).toHaveCSS("opacity", "1");
  await row(page, /Server/).click(); // unfolds it, and leaves the focus on the row
  await page.mouse.move(0, 0);
  await expect(about("Server")).toHaveCSS("opacity", "0");
  await about("Server").click();
  await expect(page.getByRole("complementary", { name: "Area MCP" })).toBeVisible();
  await expect(row(page, /Server/)).toHaveAttribute("aria-expanded", "true"); // the row's click is still the fold's
  await row(page, "The sub plan").click();
  await row(page, /SUB/).focus();
  await page.keyboard.press("Tab");
  await expect(about("SUB")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#sub$/);
  await expect(page.getByRole("complementary", { name: "Area SUB" })).toBeVisible();
  await page.getByRole("button", { name: "Fit to view" }).click();
  await expect(page.getByRole("tab", { name: "graph" })).toHaveAttribute("aria-selected", "true");
});

test("follows the status filters, and offers no area filters, which are one project's", async ({ page }) => {
  await row(page, /Server/).click();
  await page.locator('.toolbtn[aria-label="Settings"]').click();
  await expect(page.locator(".settings__label", { hasText: "Areas" })).toHaveCount(0);
  await page.locator(".settings .chip", { hasText: "Done" }).first().click();
  await expect(row(page, /\+1 item done/)).toHaveCount(0);
  await expect(page.locator(".settings__note")).toHaveText("3 hidden by these filters"); // both plans' finished items
});

test("dims nothing in the pane for the graph's area filters, and leaves them as they are", async ({ page }) => {
  await page.getByRole("tab", { name: "graph" }).click();
  await page.locator('.toolbtn[aria-label="Settings"]').click();
  await page.getByRole("button", { name: "Hide all" }).click();
  await page.getByRole("tab", { name: "plan" }).click();
  await page.getByRole("button", { name: "About Server" }).click();
  const inPane = page.getByRole("complementary", { name: "Area MCP" }).getByRole("button", { name: /MCP-1 / });
  await expect(inPane).toHaveAttribute("data-hidden", "false");
  await inPane.click();
  await expect(row(page, /MCP-1 /)).toBeInViewport();
  await page.getByRole("tab", { name: "graph" }).click();
  await expect(page.getByText("items are hidden by the view")).toBeVisible();
});

test("fits a phone, and is a tab in its bottom bar", async ({ page }) => {
  await page.getByRole("tab", { name: "graph" }).click();
  await page.setViewportSize({ width: 320, height: 700 });
  const tab = page.getByRole("tab", { name: "plan" });
  await expect(tab).toBeInViewport({ ratio: 1 });
  expect((await tab.boundingBox())!.y).toBeGreaterThan(600);
  await tab.click();
  await row(page, /Server/).click();
  await expect(row(page, /MCP-1 /)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  // The long name gives way to what follows it, and the button shows with no pointer on the row.
  await page.mouse.move(0, 0);
  const about = page.getByRole("button", { name: "About Server" });
  await expect(about).toHaveCSS("opacity", "1");
  for (const part of [row(page, /Server/).getByText("MCP", { exact: true }), row(page, /Server/).getByText("2 open"), about]) await expect(part).toBeInViewport({ ratio: 1 });
  await about.click();
  await expect(page.getByRole("complementary", { name: "Area MCP" })).toBeVisible();
});

test("picking a project in the switcher lights up its row, unfolding to it and scrolling only when it is out of view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 }); // a phone's switcher, which the side bar has too
  const pick = (key: string) => page.getByRole("combobox", { name: "Project" }).selectOption(key);
  const lit = page.locator(".plan-tree__row[data-flash]");
  await row(page, /^VIEW 60 open/).click();
  await page.locator(".plan-tree").evaluate((tree) => tree.scrollTo({ top: 600 }));
  await pick("sub");
  await expect(lit).toHaveText(/The sub plan/);
  await expect(row(page, "The sub plan")).toBeInViewport({ ratio: 1 });
  await expect(lit).toHaveCount(0); // for a moment only
  // In view already: lit where it is.
  await page.locator(".plan-tree").evaluate((tree) => tree.scrollTo({ top: 0 }));
  await pick("apm");
  await expect(lit).toHaveText(/AI PM/);
  expect(await scrolled(page)).toBe(0);
  // Folded away under its parent: unfolded to.
  await row(page, "AI PM").click();
  await expect(row(page, "The sub plan")).toHaveCount(0);
  await pick("sub");
  await expect(lit).toHaveText(/The sub plan/);
});
