import type { Page } from "@playwright/test";

/**
 * Many tests stub `/api/store` with a plan of their own, but an item's prose comes from `/api/item` (`VIEW-29`), which
 * the real server answers from the fixture store. So opening one of the stub's items asked the server for an item it
 * never had: the pane coped (a 404 is "no such item"), but the browser logged every 404 as an error, which the console
 * guard (`console.ts`) rightly refuses.
 *
 * This answers `/api/item` from the last plan the page was served when the server has no such item, so a stub's items
 * have their prose and nothing is logged. An item neither has still gets the server's 404.
 */
export async function answerItemsFromServedStore(page: Page): Promise<void> {
  // The last store the page was served, as a promise: the item request can come while its body is still being read
  // here (the viewer opens an item straight from the hash), and reading `served` before then found nothing, so the
  // server's 404 went through and was logged. That raced, and failed a CI run now and then (#244).
  let served: Promise<{ store?: { projects?: { key: string; items?: { ref: string; body?: string }[] }[] } } | null> = Promise.resolve(null);
  page.on("response", (response) => {
    if (new URL(response.url()).pathname !== "/api/store" || !response.ok()) return;
    served = response.json().catch(() => null);
  });
  await page.route("**/api/item?*", async (route) => {
    // A test can end with this still in flight and its page closed under it, so a failure here has no one to tell.
    try {
      const real = await route.fetch();
      const params = new URL(route.request().url()).searchParams;
      const item =
        real.status() !== 404
          ? undefined
          : (await served)?.store?.projects
              ?.find((project) => project.key === params.get("project"))
              ?.items?.find((candidate) => candidate.ref === params.get("ref"));
      await (item === undefined
        ? route.fulfill({ response: real })
        : route.fulfill({ json: { ref: item.ref, body: item.body ?? "", comments: [], attachments: [] } }));
    } catch {
      // The test is over.
    }
  });
}
