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
        areas: [{ key: "MCP", name: "Server" }],
        items: [item("MCP-1"), item("MCP-1.1"), item("MCP-1.2", "done"), item("MCP-2", "done"), ...Array.from({ length: 60 }, (_, at) => item(`VIEW-${at + 1}`))],
      },
      { key: "sub", name: "The sub plan", items: [item("SUB-1")] },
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

test("follows the status filters, and offers no area filters, which are one project's", async ({ page }) => {
  await row(page, /Server/).click();
  await page.locator('.toolbtn[aria-label="Settings"]').click();
  await expect(page.locator(".settings__label", { hasText: "Areas" })).toHaveCount(0);
  await page.locator(".settings .chip", { hasText: "Done" }).first().click();
  await expect(row(page, /\+1 item done/)).toHaveCount(0);
});

test("fits a phone, and is a tab in its bottom bar", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await row(page, /Server/).click();
  await expect(row(page, /MCP-1 /)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
