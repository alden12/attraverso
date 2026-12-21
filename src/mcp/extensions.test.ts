/**
 * What the viewer host serves beside the plan: matched by its prefix, and answered through the node adapter. A made-up
 * extension stands in for the reviews, so these tests are about the adapter alone.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { extensionFor, serveExtension, type ViewerExtension } from "./extensions";

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((done) => done()));

/** Echoes what it is given, under `/echo`, and answers nothing under `/echo/skip`. */
const echo: ViewerExtension = {
  prefix: "/echo",
  label: "Echo",
  async handle(request) {
    const url = new URL(request.url);
    if (url.pathname === "/echo/skip") return undefined;
    const body = request.method === "POST" ? await request.text() : "";
    return new Response(JSON.stringify({ path: url.pathname, body }), { headers: { "x-from": "echo" } });
  },
};

describe("serving an extension", () => {
  it("matches its prefix only, and answers through the node adapter with its body and headers", async () => {
    const extensions = [echo];
    expect(extensionFor(extensions, "/echo")).toBeDefined();
    expect(extensionFor(extensions, "/echo/api/reviews")).toBeDefined();
    expect(extensionFor(extensions, "/echoes")).toBeUndefined();
    expect(extensionFor(extensions, "/api/store")).toBeUndefined();

    const server: Server = createServer((request, response) => {
      void serveExtension(extensions[0]!, request, response, "http://127.0.0.1").then((answered) => {
        if (!answered) response.end("passed on");
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    cleanup.push(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const posted = await fetch(`${base}/echo/api/reading`, { method: "POST", body: "hello" });
    expect(posted.headers.get("x-from")).toBe("echo");
    expect(posted.headers.get("cache-control")).toBe("no-store");
    expect(await posted.json()).toEqual({ path: "/echo/api/reading", body: "hello" });
    expect(await (await fetch(`${base}/echo/skip`)).text()).toBe("passed on");
  });
});
