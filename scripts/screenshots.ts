/**
 * Takes the README's screenshots (`DIST-8.1`): the graph, the board, the calendar and the graph on a phone, into
 * `docs/screenshots/`, so retaking them is one command rather than an afternoon (`DIST-8`).
 *
 *   yarn workspace attraverso screenshots [--project <key>] [--item <ref>]
 *
 * It serves the viewer with the dev server, over whatever plan that finds (`APM_STORE_PATH`, else the nearest
 * `attraverso.yaml` and the plans below it, as `yarn viewer` does), and drives it with Playwright, which the e2e suite
 * already installs. `--project` picks the project (the first otherwise); `--item` opens one in the board's pane, so the
 * shot shows an item's body and its source references (`CTX-13`).
 *
 * **Framed as the README places them**: the graph wide and centred at the end of Why, the other three in a row. Done
 * items are hidden, as a person looking at what is left would.
 *
 * **Stable pixels**: a fixed viewport and scale, reduced motion, fonts loaded and the layout settled before each
 * shot, and the plan's committed layout drawn, so a retake with nothing changed gives the same picture and a diff in
 * a pull request means something changed. Run by hand, before a release, rather than on every viewer change, which
 * would churn four binary files through every pull request; the images are committed like any other change.
 */
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import { createServer as createViteServer } from "vite";

const core = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(core, "docs", "screenshots");

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

/** A port nothing is listening on. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });

async function waitFor(url: string, ms = 60_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`the viewer did not start at ${url}`);
}

/** Once the page has drawn its plan and stopped moving. */
async function settled(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
}

/**
 * Zoom the graph in around a point, as a trackpad pinch does (a wheel with Control held), so a shot of a big plan
 * is close enough to read rather than the whole map at a size where every title is a grey line.
 */
async function zoomAt(page: Page, x: number, y: number, delta: number): Promise<void> {
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -delta);
  await page.keyboard.up("Control");
}

/** Hide done items, from the settings pane, then close it. */
async function hideDone(page: Page): Promise<void> {
  await page.locator('.toolbtn[aria-label="Settings"]').click();
  await page.locator(".settings .chip", { hasText: "done" }).first().click();
  await page.locator('aside.detail[aria-label="Settings"]').getByRole("button", { name: "Close" }).click();
}

async function main(): Promise<void> {
  const port = await freePort();
  // No ask to npm from a screenshot run (VIEW-82).
  process.env.ATTRAVERSO_NO_UPDATE_CHECK = "1";
  // The dev server `yarn viewer` runs, in this process, so it closes with the run.
  const viewer = await createViteServer({
    configFile: join(core, "roadmap", "vite.config.ts"),
    logLevel: "warn",
    server: { port, strictPort: true, host: "127.0.0.1" },
  });
  await viewer.listen();
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${base}/api/store`);
    const project = arg("project");
    const item = arg("item");
    const hash = project === undefined ? "" : `#${encodeURIComponent(project)}`;
    mkdirSync(out, { recursive: true });
    const browser = await chromium.launch();
    try {
      const desktop = await browser.newContext({ viewport: { width: 1400, height: 1200 }, reducedMotion: "reduce", colorScheme: "dark" });
      const page = await desktop.newPage();
      await page.goto(`${base}/${hash}`);
      await page.locator(".react-flow__node").first().waitFor();
      await hideDone(page);
      await settled(page);
      // Hiding done items closes the map up, so it is fitted again to fill the frame.
      await page.locator(".react-flow__controls-fitview").click();
      await settled(page);
      await zoomAt(page, 760, 400, 50);
      await settled(page);
      await page.screenshot({ path: join(out, "desktop-graph.jpg"), quality: 85 });

      await page.setViewportSize({ width: 1400, height: 1066 });
      await page.getByRole("tab", { name: /board/i }).click();
      if (item !== undefined) await page.locator(".board__card", { hasText: new RegExp(`\\b${item}\\b`) }).first().click();
      // Opening a card scrolls the board to it; the shot is of the board from its top, with the pane beside it.
      await page.locator(".board").evaluate((board) => board.scrollTo(0, 0));
      await settled(page);
      await page.screenshot({ path: join(out, "desktop-board.jpg"), quality: 85 });

      if (item !== undefined) await page.locator(".detail__close").first().click();
      await page.setViewportSize({ width: 1400, height: 1062 });
      await page.getByRole("tab", { name: /calendar/i }).click();
      // By when items last changed: planned dates are few, and a month of them can be empty.
      await page.getByRole("button", { name: "Modified" }).click();
      await settled(page);
      await page.screenshot({ path: join(out, "desktop-calendar.jpg"), quality: 85 });
      await desktop.close();

      // A phone: under the viewer's 700px line, so it draws the phone layout, at a phone's density.
      const phone = await browser.newContext({ viewport: { width: 390, height: 710 }, deviceScaleFactor: 1.27, isMobile: true, hasTouch: true, reducedMotion: "reduce", colorScheme: "dark" });
      const mobile = await phone.newPage();
      await mobile.goto(`${base}/${hash}`);
      await mobile.locator(".react-flow__node").first().waitFor();
      await settled(mobile);
      await zoomAt(mobile, 195, 330, 30);
      await settled(mobile);
      await mobile.screenshot({ path: join(out, "mobile-graph.jpg"), quality: 85 });
      await phone.close();
    } finally {
      await browser.close();
    }
    console.log(`screenshots written to ${out}`);
  } finally {
    await viewer.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
