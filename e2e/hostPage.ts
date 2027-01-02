import { expect, type Page } from "@playwright/test";
import type { PageType } from "../roadmap/extensions";

/**
 * Open the viewer as a page of the VS Code extension mounts it, with the other views in tabs of their own: the side bar,
 * or given a view, the tab of that one view (`mountViewer` in `roadmap/mount.tsx`). `asked` reads what it asked its host for.
 */
export async function openInHost(page: Page, pageType: PageType = "side-bar"): Promise<void> {
  await page.route("**/", async (route) => {
    const html = await (await route.fetch()).text();
    const host = `<script type="module">import { mountViewer } from "/mount.tsx"; mountViewer({ extensionTabs: false, pageType: ${JSON.stringify(pageType)}, openView: (view, hash) => { window.asked = view + " " + (hash ?? "as it was"); } });</script>`;
    const swapped = html.replace(/<script type="module" src="[^"]*main\.tsx[^"]*"><\/script>/, host);
    expect(swapped).not.toBe(html);
    await route.fulfill({ body: swapped, contentType: "text/html" });
  });
  await page.goto("/#apm");
}

/** The last view asked for, and the hash to show there. */
export const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: string }).asked);
