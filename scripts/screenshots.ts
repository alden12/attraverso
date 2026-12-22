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

/**
 * Each shot's frame. The desktop three share a width so the viewer draws one layout; the heights were set by eye
 * against the README, which shows the graph 760px wide on its own and the board, calendar and phone in one row (340,
 * 340 and 150px wide), so each height is what gives that image its proportions there. The phone is under the viewer's
 * 700px line (`NARROW_SCREEN_PX` in roadmap/App.tsx), so it draws the phone layout, at a phone's density.
 */
const FRAMES = {
  graph: { width: 1400, height: 1200 },
  board: { width: 1400, height: 1066 },
  calendar: { width: 1400, height: 1062 },
  phone: { width: 390, height: 710 },
};
const PHONE_SCALE = 1.27;
const JPEG_QUALITY = 85;
/** What both browser contexts share, for stable pixels: no animation mid-shot, and the viewer's dark theme. */
const CONTEXT = { reducedMotion: "reduce", colorScheme: "dark" } as const;
/** Where to zoom in and by how much, set by eye: the point stays put, and the delta brings a card's title to a readable size. */
const ZOOM = { graph: { x: 760, y: 400, delta: 50 }, phone: { x: 195, y: 330, delta: 30 } };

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

/**
 * Hide done items from the settings, then close them. Which statuses are hidden is the page's own state, not kept in
 * browser storage, so every context does this for itself. A wide screen shows the settings in the side pane, closed
 * by its Close button; under 700px they open as a dialog over a backdrop, closed by a click on the backdrop, below
 * the dialog (which hangs from the toolbar).
 */
async function hideDone(page: Page, { narrow }: { narrow: boolean }): Promise<void> {
  await page.locator('.toolbtn[aria-label="Settings"]').click();
  if (narrow) {
    await page.locator('.settings[role="dialog"] .chip', { hasText: "done" }).first().click();
    const { height } = page.viewportSize() ?? FRAMES.phone;
    await page.locator(".settings__backdrop").click({ position: { x: 8, y: height - 8 } });
    await page.locator('.settings[role="dialog"]').waitFor({ state: "detached" });
  } else {
    await page.locator(".settings .chip", { hasText: "done" }).first().click();
    await page.locator('aside.detail[aria-label="Settings"]').getByRole("button", { name: "Close" }).click();
  }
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
      const desktop = await browser.newContext({ viewport: FRAMES.graph, ...CONTEXT });
      const page = await desktop.newPage();
      await page.goto(`${base}/${hash}`);
      await page.locator(".react-flow__node").first().waitFor();
      await hideDone(page, { narrow: false });
      await settled(page);
      // Hiding done items closes the map up, so it is fitted again to fill the frame.
      await page.locator(".react-flow__controls-fitview").click();
      await settled(page);
      await zoomAt(page, ZOOM.graph.x, ZOOM.graph.y, ZOOM.graph.delta);
      await settled(page);
      await page.screenshot({ path: join(out, "desktop-graph.jpg"), quality: JPEG_QUALITY });

      await page.setViewportSize(FRAMES.board);
      await page.getByRole("tab", { name: /board/i }).click();
      if (item !== undefined) {
        // By the ref each card carries exactly, so `MCP-3` is never `MCP-3.1` or a card whose title mentions it.
        const card = page.locator(`.board__card[data-ref="${item}"]`).first();
        try {
          await card.waitFor({ timeout: 10_000 });
        } catch {
          throw new Error(`no card on the board for --item ${item}: is it in this project, and not done (done items are hidden)?`);
        }
        await card.click();
      }
      // Opening a card scrolls the board to it; the shot is of the board from its top, with the pane beside it.
      await page.locator(".board").evaluate((board) => board.scrollTo(0, 0));
      await settled(page);
      await page.screenshot({ path: join(out, "desktop-board.jpg"), quality: JPEG_QUALITY });

      if (item !== undefined) await page.locator(".detail__close").first().click();
      await page.setViewportSize(FRAMES.calendar);
      await page.getByRole("tab", { name: /calendar/i }).click();
      // By when items last changed: planned dates are few, and a month of them can be empty.
      await page.getByRole("button", { name: "Modified" }).click();
      await settled(page);
      await page.screenshot({ path: join(out, "desktop-calendar.jpg"), quality: JPEG_QUALITY });
      await desktop.close();

      const phone = await browser.newContext({ viewport: FRAMES.phone, deviceScaleFactor: PHONE_SCALE, isMobile: true, hasTouch: true, ...CONTEXT });
      const mobile = await phone.newPage();
      await mobile.goto(`${base}/${hash}`);
      await mobile.locator(".react-flow__node").first().waitFor();
      await hideDone(mobile, { narrow: true });
      await settled(mobile);
      // Fitted again after hiding, as on the desktop.
      await mobile.locator(".react-flow__controls-fitview").click();
      await settled(mobile);
      await zoomAt(mobile, ZOOM.phone.x, ZOOM.phone.y, ZOOM.phone.delta);
      await settled(mobile);
      await mobile.screenshot({ path: join(out, "mobile-graph.jpg"), quality: JPEG_QUALITY });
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
