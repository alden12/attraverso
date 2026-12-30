import type { Page } from "@playwright/test";
import { expect, test } from "./console";
import { answerItemsFromServedStore } from "./stubbedStore";

declare global {
  interface Window {
    /** How far above the panel the sheet has been, for the throw's test. */
    past?: number;
  }
}

/** What the VS Code side bar needs of the viewer (`DIST-28`): its own layout, a graph shown elsewhere, and links to it. */
const item = (ref: string) => ({ ref, area: ref.split("-")[0]!, title: `the ${ref} work`, status: ref === "VIEW-30" ? "done" : "to-do", parent: null });
const PLAN = { path: "/tmp/repo/attraverso.yaml", store: { projects: [{ key: "apm", name: "AI PM", areas: [], items: ["CTX", "DATA", "MCP", "VIEW"].flatMap((area) => Array.from({ length: 30 }, (_, at) => item(`${area}-${at + 1}`))), next: Array.from({ length: 30 }, (_, at) => `MCP-${at + 1}`) }] } };

test.beforeEach(async ({ page }) => {
  await answerItemsFromServedStore(page);
  await page.route("**/api/store", (route) => route.fulfill({ json: PLAN }));
});

/** The viewer mounted by a host with a graph of its own, as the extension's side bar page does. */
const openSideBar = async (page: Page) => {
  await page.setViewportSize({ width: 300, height: 800 });
  await page.route("**/", async (route) => {
    const html = await (await route.fetch()).text();
    const host = `<script type="module">import { mountViewer } from "/mount.tsx"; mountViewer({ extensionTabs: false, openGraph: (hash) => { window.asked = hash ?? "as it was"; } });</script>`;
    const swapped = html.replace(/<script type="module" src="[^"]*main\.tsx[^"]*"><\/script>/, host);
    expect(swapped).not.toBe(html);
    await route.fulfill({ body: swapped, contentType: "text/html" });
  });
  await page.goto("/#apm");
};
const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: string }).asked);
const nextList = (page: Page) => page.getByRole("list", { name: "Next entries" });

test("a host with its own graph gets Home and Plan, and is asked for the graph, or an item on it", async ({ page }) => {
  await openSideBar(page);
  await expect(page.getByRole("tab")).toHaveText(["Home", "Plan"]);
  await expect(page.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  expect(await asked(page)).toBe("as it was");
  await page.getByRole("tab", { name: "Plan" }).click();
  await page.getByRole("treeitem", { name: /^▸?\s*DATA/ }).click();
  await page.getByRole("treeitem", { name: /DATA-1 / }).getByRole("button").click();
  await page.getByRole("button", { name: "Show this item in" }).click();
  await page.getByRole("menuitem", { name: "Show in the graph" }).click();
  expect(await asked(page)).toBe("#apm/DATA-1?graph");
  await expect(page.locator(".detail__id")).toHaveText("DATA-1"); // still open here
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "About DATA" }).click();
  await expect(page.getByRole("complementary", { name: "Area DATA" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fit to view" })).toHaveCount(0); // it has no graph to fit it in
});

/** The sheet at rest, slid all the way in and covering this share of the panel. */
const sheetAt = async (page: Page, share: number) => {
  const sheet = page.locator(".sheet:not([data-moving])");
  await expect.poll(async () => {
    const [box, body] = [await sheet.boundingBox(), await page.locator(".body").boundingBox()];
    if (box === null || body === null || Math.abs(box.y + box.height - body.y - body.height) > 1) return null;
    return Math.round((box.height / body.height) * 100);
  }).toBe(share * 100);
};
/** Dragged by its top edge, or anywhere on the header under it. */
const dragSheet = async (page: Page, by: number, held = ".sheet__handle", button: "left" | "right" = "left") => {
  const grip = (await page.locator(held).boundingBox())!;
  const [x, y] = [grip.x + grip.width * 0.6, grip.y + grip.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  await page.mouse.move(x, y + by, { steps: 8 });
  await page.mouse.up({ button });
};

test("an item opens in a sheet over half the list, its row scrolled clear of it, and clicked again it closes", async ({ page }) => {
  await openSideBar(page);
  await page.getByRole("button", { name: "Show more" }).click();
  const row = nextList(page).getByRole("button", { name: "MCP-9 " });
  const above = nextList(page).getByRole("button", { name: "MCP-7 " });
  await expect(row).toBeInViewport({ ratio: 1 });
  await row.click(); // low enough to be under the sheet
  await expect(page.locator(".sheet .detail__id")).toHaveText("MCP-9");
  await expect(row).toHaveAttribute("aria-current", "true");
  await sheetAt(page, 0.5);
  const clearOfSheet = async () => {
    const [sheet, box] = [(await page.locator(".sheet").boundingBox())!, (await row.boundingBox())!];
    return sheet.y - (box.y + box.height);
  };
  await expect.poll(clearOfSheet).toBeGreaterThan(7); // it stops 8px above, so by then the scroll is over
  const before = (await above.boundingBox())!.y;
  await above.click(); // already in view, so nothing moves
  await expect(page.locator(".sheet .detail__id")).toHaveText("MCP-7");
  await page.waitForTimeout(300);
  expect((await above.boundingBox())!.y).toBeCloseTo(before, 0);
  await above.click();
  await expect(page.locator(".sheet")).toHaveCount(0);
});

test("the sheet is dragged or maximised to fill the panel, back to half, and closed", async ({ page }) => {
  await openSideBar(page);
  const row = nextList(page).getByRole("button", { name: "MCP-1 the" });
  await row.click();
  await sheetAt(page, 0.5);
  await dragSheet(page, -320);
  await sheetAt(page, 1);
  await page.getByRole("button", { name: "Restore to half" }).click();
  await sheetAt(page, 0.5);
  await page.getByRole("button", { name: "Maximise" }).click();
  await sheetAt(page, 1);
  await page.getByRole("tab", { name: "Plan" }).click(); // behind it, so it makes room to see it
  await sheetAt(page, 0.5);
  await dragSheet(page, -320, ".sheet .detail__head");
  await sheetAt(page, 1);
  await dragSheet(page, 600, ".sheet .detail__head");
  await expect(page.locator(".sheet")).toHaveCount(0);
  await page.getByRole("tab", { name: "Home" }).click();
  await row.click();
  await page.getByRole("button", { name: "Maximise" }).click();
  await sheetAt(page, 1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sheet")).toHaveCount(0);
  await row.click(); // closed full, and opened at half again
  await sheetAt(page, 0.5);
});

test("an area and search open in the sheet too, and the area's row stays in view", async ({ page }) => {
  await openSideBar(page);
  await page.setViewportSize({ width: 300, height: 260 }); // four areas reach past half of it
  await page.getByRole("tab", { name: "Plan" }).click();
  const about = page.getByRole("button", { name: "About VIEW" });
  await about.click();
  await expect(page.locator(".sheet").getByRole("complementary", { name: "Area VIEW" })).toBeVisible();
  await expect.poll(async () => (await page.locator(".sheet").boundingBox())!.y - (await about.boundingBox())!.y).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.locator(".sheet").getByRole("searchbox").or(page.locator(".sheet input"))).toBeFocused();
});

test("opening search leaves the list where it is while the sheet slides in", async ({ page }) => {
  await openSideBar(page);
  await expect(nextList(page)).toBeVisible();
  // The box is focused while the sheet is still below the panel, which a browser answers by scrolling to it.
  const moved = await page.evaluate(async () => {
    const list = document.querySelector(".home")!;
    const start = list.getBoundingClientRect().top;
    let furthest = 0;
    document.querySelector<HTMLElement>('button[aria-label="Search"]')!.click();
    for (const until = performance.now() + 400; performance.now() < until; ) {
      await new Promise(requestAnimationFrame);
      furthest = Math.max(furthest, Math.abs(list.getBoundingClientRect().top - start));
    }
    return furthest;
  });
  expect(moved).toBe(0);
  await expect(page.locator(".sheet input")).toBeFocused();
});

test("Home shows the first few on Next, and more or fewer when asked", async ({ page }) => {
  await openSideBar(page);
  const tiles = nextList(page).getByRole("listitem");
  await expect(tiles).toHaveCount(4);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(tiles).toHaveCount(14);
  await page.getByRole("button", { name: "Show fewer" }).click();
  await expect(tiles).toHaveCount(4);
  await expect(page.getByRole("heading", { name: "Next" })).toBeInViewport();
});

test("a side bar dragged wide keeps its layout", async ({ page }) => {
  await openSideBar(page);
  await page.setViewportSize({ width: 900, height: 700 });
  await nextList(page).getByRole("button", { name: "MCP-1 the" }).click();
  await sheetAt(page, 0.5);
  const tabs = (await page.getByRole("tablist").boundingBox())!;
  expect(tabs.y).toBeGreaterThan(600);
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

test("the toolbar's labels give way to the project's name in a narrow side bar", async ({ page }) => {
  await openSideBar(page);
  const label = page.locator(".filters .toolbtn__sub", { hasText: "Graph" });
  await expect(label).toBeVisible();
  await page.setViewportSize({ width: 220, height: 700 });
  await expect(label).toBeHidden();
  await expect(page.getByRole("button", { name: "Graph", exact: true })).toBeVisible();
  // Shown again, VS Code's webview is 300x150 for a moment, and the extension holds the page at its own width.
  await page.evaluate(() => (document.documentElement.style.width = "220px"));
  await page.setViewportSize({ width: 300, height: 150 });
  await page.waitForFunction(() => window.innerWidth === 300);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))); // handled by now
  await expect(label).toBeHidden();
  await page.evaluate(() => (document.documentElement.style.width = ""));
  await expect(label).toBeVisible();
});

test("the sheet's buttons are evenly spaced and level, with an item's menu and without", async ({ page }) => {
  await openSideBar(page);
  const middles = async (names: string[]) => {
    const boxes = await Promise.all(names.map((name) => page.locator(".sheet").getByRole("button", { name, exact: true }).boundingBox()));
    return boxes.map((box) => ({ x: Math.round(box!.x + box!.width / 2), y: Math.round(box!.y + box!.height / 2) }));
  };
  await nextList(page).locator(".next-tile__main").first().click();
  await sheetAt(page, 0.5);
  const [grow, menu, close] = await middles(["Maximise", "Show this item in", "Close"]);
  expect(menu!.x - grow!.x).toBe(close!.x - menu!.x);
  expect(new Set([grow!.y, menu!.y, close!.y]).size).toBe(1);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(".sheet input").first()).toBeVisible();
  const [alone, shut] = await middles(["Maximise", "Close"]);
  expect(shut!.x - alone!.x).toBe(close!.x - menu!.x);
  expect(alone!.y).toBe(shut!.y);
});

test("a sheet thrown up keeps its speed, and springs back from past the top", async ({ page }) => {
  await openSideBar(page);
  await nextList(page).getByRole("button", { name: "MCP-1 the" }).click();
  await sheetAt(page, 0.5);
  await page.evaluate(() => {
    const [sheet, body] = [document.querySelector(".sheet")!, document.querySelector(".body")!];
    const watch = () => {
      const past = body.getBoundingClientRect().top - sheet.getBoundingClientRect().top;
      window.past = Math.max(window.past ?? 0, past);
      requestAnimationFrame(watch);
    };
    watch();
  });
  await dragSheet(page, -320); // let go short of the top, which from rest it would only just reach
  await sheetAt(page, 1);
  const past = (await page.evaluate(() => window.past))!;
  expect(past).toBeGreaterThan(5);
  expect(past).toBeLessThanOrEqual(24); // however hard the throw, or the header goes out of sight
});

test("only the main button drags the sheet, and a tab pressed as it closes doesn't bring it back", async ({ page }) => {
  await openSideBar(page);
  await nextList(page).getByRole("button", { name: "MCP-1 the" }).click();
  await sheetAt(page, 0.5);
  await dragSheet(page, -320, ".sheet__handle", "right");
  await sheetAt(page, 0.5);
  await dragSheet(page, 300);
  await page.getByRole("tab", { name: "Plan" }).click();
  await expect(page.locator(".sheet")).toHaveCount(0);
});

test("an item's menu closes on its own, and showing the item in the plan makes a filled sheet give way", async ({ page }) => {
  await openSideBar(page);
  await page.getByRole("tab", { name: "Plan" }).click();
  await page.getByRole("treeitem", { name: /^▸?\s*DATA/ }).click();
  const row = page.getByRole("treeitem", { name: /DATA-1 / });
  await row.getByRole("button").click();
  const [button, menu] = [page.getByRole("button", { name: "Show this item in" }), page.getByRole("menu")];
  const closers = [() => page.keyboard.press("Escape"), () => page.locator(".topbar__title").click({ position: { x: 1, y: 1 } }), () => button.click(), () => page.locator(".sheet__handle").click()];
  for (const close of closers) {
    await button.click();
    await expect(menu).toBeVisible();
    await close();
    await expect(menu).toHaveCount(0);
    await sheetAt(page, 0.5);
  }
  await page.getByRole("button", { name: "Maximise" }).click();
  await sheetAt(page, 1);
  await button.click();
  await page.getByRole("menuitem", { name: "Show in the plan" }).click();
  await sheetAt(page, 0.5);
  await expect.poll(async () => (await page.locator(".sheet").boundingBox())!.y - (await row.boundingBox())!.y).toBeGreaterThan(20);
});

test("Escape closes the sheet, unless something open over it has used the press", async ({ page }) => {
  await openSideBar(page);
  await nextList(page).locator(".next-tile__main").first().click();
  await sheetAt(page, 0.5);
  // Any popover, by the contract they share (`useEscape`) rather than by one of their names.
  await page.evaluate(() => document.addEventListener("keydown", (event) => event.preventDefault(), { once: true }));
  await page.keyboard.press("Escape");
  await expect(page.locator(".sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sheet")).toHaveCount(0);
});
