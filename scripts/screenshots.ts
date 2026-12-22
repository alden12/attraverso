/**
 * Takes the README's screenshots (`DIST-8.1`): the graph, the board, the calendar and the graph on a phone, into
 * `docs/screenshots/`, so retaking them is one command rather than an afternoon (`DIST-8`).
 *
 *   yarn workspace attraverso screenshots [--project <key>] [--item <ref>] [--date <YYYY-MM-DD>]
 *
 * **Of the demo plan** (`docs/demo/`, built by `scripts/demoPlan.ts`), a mad scientist's, so the public README shows
 * no one's real work; `--project lair --item DOOM-1.3` is the default. `APM_STORE_PATH` points it at other plan files
 * instead, as it does `yarn viewer`, where `--project` picks the project (the first otherwise) and `--item` opens one
 * in the board's pane, so the shot shows an item's body and its source references (`CTX-13`).
 *
 * It serves the viewer with the dev server and drives it with Playwright, which the e2e suite already installs.
 *
 * **Framed as the README places them**: the graph wide and centred at the end of Why, the other three in a row. Done
 * items stay shown, so the demo's history (what the scientist got working, and what was recalled) is on the map too.
 *
 * **Stable pixels**: a fixed viewport and scale, reduced motion, fonts loaded and the layout settled before each
 * shot, and the browser's clock frozen to the plan's newest change (or `--date`), so the calendar opens on the same
 * month with the same day marked whenever it runs. A retake with nothing changed gives the same picture, and a diff in a pull request
 * means something changed. Run by hand, before a release, rather than on every viewer change, which would churn four
 * binary files through every pull request; the images are committed like any other change.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import { createServer as createViteServer } from "vite";

const core = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(core, "docs", "screenshots");
/** The demo plan's files, and what the shots show of it by default. */
const DEMO = { files: ["lair.yaml", "plants.yaml"].map((name) => join(core, "docs", "demo", name)), project: "lair", item: "DOOM-1.3" };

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
 * The newest `updated_at` in the plan files, as the moment the browser's clock is frozen to: the calendar opens on
 * that month with that day marked, so a retake next month draws the same calendar. Read from the files with a pattern
 * rather than parsed, since any change the plan records has one, wherever it sits.
 */
function newestChange(files: string[]): Date {
  const stamps = files.flatMap((file) => [...readFileSync(file, "utf8").matchAll(/updated_at: "?([0-9TZ:.-]+)"?/g)].map((match) => match[1]!));
  const newest = stamps.sort().at(-1);
  if (newest === undefined) throw new Error(`no updated_at in ${files.join(", ")}, so there is no date to freeze the clock to`);
  return new Date(newest);
}

async function main(): Promise<void> {
  const port = await freePort();
  const demo = process.env.APM_STORE_PATH === undefined;
  if (demo) process.env.APM_STORE_PATH = DEMO.files.join(delimiter);
  const date = arg("date");
  const now = date === undefined ? newestChange(process.env.APM_STORE_PATH!.split(delimiter)) : new Date(date);
  if (Number.isNaN(now.getTime())) throw new Error(`--date ${date} is not a date: give one as YYYY-MM-DD`);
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
    const project = arg("project") ?? (demo ? DEMO.project : undefined);
    const item = arg("item") ?? (demo ? DEMO.item : undefined);
    const hash = project === undefined ? "" : `#${encodeURIComponent(project)}`;
    mkdirSync(out, { recursive: true });
    const browser = await chromium.launch();
    try {
      const desktop = await browser.newContext({ viewport: FRAMES.graph, ...CONTEXT });
      const page = await desktop.newPage();
      await page.clock.setFixedTime(now);
      await page.goto(`${base}/${hash}`);
      await page.locator(".react-flow__node").first().waitFor();
      await settled(page);
      // Fitted, as a person pressing the button sees the whole map.
      await page.locator(".react-flow__controls-fitview").click();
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
          throw new Error(`no card on the board for --item ${item}: is it in this project?`);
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
      await mobile.clock.setFixedTime(now);
      await mobile.goto(`${base}/${hash}`);
      await mobile.locator(".react-flow__node").first().waitFor();
      await settled(mobile);
      await mobile.locator(".react-flow__controls-fitview").click();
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
