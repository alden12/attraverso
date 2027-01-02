import type { Page } from "@playwright/test";
import { expect, test } from "./console";
import { asked, openInHost } from "./hostPage";
import { answerItemsFromServedStore } from "./stubbedStore";

/** A page that is one view (`DIST-11.5`), as each of the VS Code extension's editor tabs is: no menu, and links to the rest. */
const item = (ref: string, extra = {}) => ({ ref, area: ref.split("-")[0]!, title: `the ${ref} work`, status: "to-do", parent: null, ...extra });
const PLAN = {
  path: "/tmp/repo/attraverso.yaml",
  store: {
    projects: [
      { key: "apm", name: "AI PM", areas: [], items: [...Array.from({ length: 40 }, (_, at) => item(`VIEW-${at + 1}`)), item("DATA-1", { due: "2031-03-14" })], next: ["VIEW-1"] },
      { key: "sub", name: "The sub plan", areas: [], items: [item("SUB-1")] },
    ],
  },
};

const openTab = async (page: Page, only: keyof typeof DRAWN, width = 1000, projects = PLAN.store.projects) => {
  await page.setViewportSize({ width, height: 700 });
  await answerItemsFromServedStore(page);
  await page.route("**/api/store", (route) => route.fulfill({ json: { ...PLAN, store: { projects } } }));
  await openInHost(page, only);
};
const goTo = (page: Page, hash: string) => page.evaluate((to) => void (window.location.hash = to), hash);

const DRAWN = { graph: ".react-flow", board: ".board", calendar: ".cal" };
for (const only of ["graph", "board", "calendar"] as const) {
  for (const width of [1000, 480]) {
    test(`the ${only} stands alone with its settings, ${width}px wide`, async ({ page }) => {
      await openTab(page, only, width);
      await expect(page.locator(DRAWN[only])).toBeVisible();
      await expect(page.getByRole("tablist")).toHaveCount(0);
      // The calendar shows every project at once, so it has no switcher.
      if (only !== "calendar") await expect(page.locator(".project-fab")).toBeInViewport({ ratio: 1 });
      expect(await page.locator(".body").evaluate((body) => body.getBoundingClientRect().height)).toBe(700); // no room left for a menu
      await page.getByRole("button", { name: "Settings" }).click();
      const settings = page.getByRole("complementary", { name: "Settings" });
      await expect(settings).toBeVisible();
      await settings.getByRole("button", { name: "Close" }).click();
      await expect(settings).toHaveCount(0);
    });
  }
}

test("the board's settings float at its bottom right, clear of the last cards and of an open item", async ({ page }) => {
  await openTab(page, "board");
  const settings = page.getByRole("button", { name: "Settings" });
  const edges = async () => settings.evaluate((button) => ({ right: Math.round(button.getBoundingClientRect().right), bottom: Math.round(button.getBoundingClientRect().bottom) }));
  expect(await edges()).toEqual({ right: 984, bottom: 684 });
  await goTo(page, "#apm/VIEW-40"); // unfolds the lane, so its last card is there
  await expect(page.locator(".detail__id")).toHaveText("VIEW-40");
  const board = page.locator(".board");
  await board.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const last = await board.getByText("the VIEW-40 work").evaluate((card) => card.getBoundingClientRect().bottom);
  expect(last).toBeLessThan(await settings.evaluate((button) => button.getBoundingClientRect().top));
  await settings.click({ trial: true }); // not under the item
});

test("a tab asked for an item opens it and goes to it, and its menu offers the other views' tabs", async ({ page }) => {
  await openTab(page, "board");
  await goTo(page, "#apm/VIEW-40");
  await expect(page.locator(".detail__id")).toHaveText("VIEW-40");
  await expect(page.locator(".board").getByText("the VIEW-40 work")).toBeInViewport();
  await page.getByRole("button", { name: "Show this item in" }).click();
  await expect(page.getByRole("menuitem", { name: /^Show/ })).toHaveText(["Show in the graph", "Show on the calendar", "Show on the board"]);
  await page.getByRole("menuitem", { name: "Show in the graph" }).click();
  expect(await asked(page)).toBe("graph #apm/VIEW-40");
  await expect(page.locator(".board")).toBeVisible(); // still the board here
  // It has no date, but the calendar's tab may be placing items by when they were created, so that is not said here.
  await page.getByRole("button", { name: "Show this item in" }).click();
  await page.getByRole("menuitem", { name: "Show on the calendar" }).click();
  expect(await asked(page)).toBe("calendar #apm/VIEW-40");
});

test("the calendar's own tab says when an item has no date to go to", async ({ page }) => {
  await openTab(page, "calendar");
  await goTo(page, "#apm/VIEW-40");
  await page.getByRole("button", { name: "Show this item in" }).click();
  await expect(page.getByRole("menuitem", { name: "Show on the calendar" })).toBeDisabled();
});

for (const only of ["graph", "board"] as const) {
  for (const left of [2, 1]) {
    test(`the ${only}'s tab keeps its switcher when its project is gone, with ${left} left`, async ({ page }) => {
      await openTab(page, only, 1000, PLAN.store.projects.slice(-left));
      await goTo(page, "#gone");
      await expect(page.getByText('No project "gone"')).toBeVisible();
      await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(1);
      await page.locator(".project-fab").click();
      await page.getByText("The sub plan", { exact: true }).click();
      await expect(page.locator(".project-fab")).toHaveText(/The sub plan/);
      await expect(page.locator(DRAWN[only])).toBeVisible();
    });
  }
}

test("a phone's project picker offers the one project left when its own is gone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/store", (route) => route.fulfill({ json: { ...PLAN, store: { projects: PLAN.store.projects.slice(-1) } } }));
  await page.goto("/#gone");
  await page.getByLabel("Project", { exact: true }).selectOption("sub");
  await expect(page.locator(".picker__name")).toHaveText("The sub plan");
  await expect(page.getByLabel("Project", { exact: true })).toHaveCount(0); // nothing else to switch to
});

test("the calendar's tab goes to an item's month", async ({ page }) => {
  await openTab(page, "calendar");
  await goTo(page, "#apm/DATA-1");
  await expect(page.locator(".detail__id")).toHaveText("DATA-1");
  await expect(page.locator(".fc-toolbar-title")).toHaveText("March 2031");
});
