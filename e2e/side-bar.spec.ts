import type { Page } from "@playwright/test";
import { expect, test } from "./console";
import { answerItemsFromServedStore } from "./stubbedStore";

/** What the VS Code side bar needs of the viewer (`DIST-28.2`): a host that shows the graph elsewhere, and links to it. */
const item = (ref: string) => ({ ref, area: ref.split("-")[0]!, title: `the ${ref} work`, status: ref === "VIEW-30" ? "done" : "to-do", parent: null });
const PLAN = { path: "/tmp/repo/attraverso.yaml", store: { projects: [{ key: "apm", name: "AI PM", areas: [], items: ["CTX", "DATA", "MCP", "VIEW"].flatMap((area) => Array.from({ length: 30 }, (_, at) => item(`${area}-${at + 1}`))) }] } };

test.beforeEach(async ({ page }) => {
  await answerItemsFromServedStore(page);
  await page.route("**/api/store", (route) => route.fulfill({ json: PLAN }));
});

/** The viewer mounted by a host with a graph of its own, as the extension's side bar page does. */
const openSideBar = async (page: Page) => {
  await page.setViewportSize({ width: 300, height: 800 });
  await page.route("**/", async (route) => {
    const html = await (await route.fetch()).text();
    const host = `<script type="module">import { mountViewer } from "/mount.tsx"; mountViewer({ extensionTabs: false, openGraph: (hash) => { window.asked = hash; } });</script>`;
    const swapped = html.replace(/<script type="module" src="[^"]*main\.tsx[^"]*"><\/script>/, host);
    expect(swapped).not.toBe(html);
    await route.fulfill({ body: swapped, contentType: "text/html" });
  });
  await page.goto("/#apm");
};

test("a host with its own graph gets the plan first, no graph tab, and is asked to show an item there", async ({ page }) => {
  await openSideBar(page);
  await expect(page.getByRole("tab", { name: "plan" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "graph" })).toHaveCount(0);
  await page.getByRole("treeitem", { name: /^▸?\s*DATA/ }).click();
  await page.getByRole("treeitem", { name: /DATA-1 / }).getByRole("button").click();
  await page.getByRole("button", { name: "Show this item in" }).click();
  await page.getByRole("menuitem", { name: "Show in the graph" }).click();
  expect(await page.evaluate(() => (window as unknown as { asked: string }).asked)).toBe("#apm/DATA-1?graph");
  await expect(page.locator(".detail__id")).toHaveText("DATA-1"); // still open here
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "About DATA" }).click();
  await expect(page.getByRole("complementary", { name: "Area DATA" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fit to view" })).toHaveCount(0); // it has no graph to fit it in
});

test("a link to an item brings the graph to it, and opens it again after it is closed", async ({ page }) => {
  await page.goto("/#apm");
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  const ask = () => page.evaluate(() => {
    if (window.location.hash === "#apm/VIEW-30") window.dispatchEvent(new HashChangeEvent("hashchange"));
    else window.location.hash = "#apm/VIEW-30";
  });
  await ask();
  const card = page.locator('.react-flow__node[data-id="VIEW-30"]');
  await expect(page.locator(".detail__id")).toHaveText("VIEW-30");
  await expect.poll(async () => (await card.boundingBox())?.width ?? 0).toBeGreaterThan(150); // zoomed to, not a speck
  await expect(card).toBeInViewport();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.locator(".detail__id")).toHaveCount(0);
  await ask();
  await expect(page.locator(".detail__id")).toHaveText("VIEW-30");
});

test("a link to an item the filters hide shows it again, on the map", async ({ page }) => {
  await page.goto("/#apm");
  const card = page.locator('.react-flow__node[data-id="VIEW-30"]');
  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator(".settings .chip", { hasText: "Done" }).first().click();
  await page.getByRole("button", { name: "Hide VIEW" }).click();
  await expect(card).toHaveCount(0);
  await page.evaluate(() => void (window.location.hash = "#apm/VIEW-30"));
  await expect(page.locator(".detail__id")).toHaveText("VIEW-30");
  await expect.poll(async () => (await card.boundingBox())?.width ?? 0).toBeGreaterThan(150); // zoomed to, not a speck
  await expect(card).toBeInViewport();
});

test("a link asking for the graph goes to it from another view, and any other link stays put", async ({ page }) => {
  await page.goto("/#apm");
  await page.getByRole("tab", { name: "board" }).click();
  await page.evaluate(() => void (window.location.hash = "#apm/DATA-1"));
  await expect(page.locator(".detail__id")).toHaveText("DATA-1");
  await expect(page.getByRole("tab", { name: "board" })).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => void (window.location.hash = "#apm/VIEW-30?graph"));
  await expect(page.locator(".detail__id")).toHaveText("VIEW-30");
  await expect(page.getByRole("tab", { name: "graph" })).toHaveAttribute("aria-selected", "true");
  const card = page.locator('.react-flow__node[data-id="VIEW-30"]');
  await expect.poll(async () => (await card.boundingBox())?.width ?? 0).toBeGreaterThan(150); // zoomed to, not a speck
});
