/**
 * The reviewer's data as the viewer host serves it (VIEW-74.2.3): the reviewer's own routes under `/reviews/`, reading
 * the primary plan's `.attraverso/reviews/`. The routes themselves are the reviewer's, tested there;
 * this is the mount.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homeStorePath } from "../serialise/store";
import { reviewsExtension, reviewsExtensions } from "./reviews";

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((done) => done());
  vi.unstubAllEnvs();
});

/** A plan's folder holding one run's review, `example-7`. */
const planWithReview = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "viewer-reviews-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const review = join(dir, ".attraverso", "reviews", "example-7");
  mkdirSync(review, { recursive: true });
  writeFileSync(join(review, "review.json"), JSON.stringify({ pr: { number: 7 } }));
  writeFileSync(join(review, "diff.json"), "[]");
  return join(dir, "attraverso.yaml");
};

const at = (path: string, init?: RequestInit) => new Request(`http://127.0.0.1${path}`, init);

describe("the reviews served beside the plan", () => {
  it("serves them only beside a plan file, and never beside the home store", () => {
    const plan = planWithReview();
    expect(reviewsExtensions([plan, "/elsewhere/attraverso.yaml"]).map((extension) => extension.prefix)).toEqual(["/reviews"]);
    // No plan file (a database-backed store), or only the home store, the fallback outside any repo: no Reviews tab.
    expect(reviewsExtensions([])).toEqual([]);
    vi.stubEnv("HOME", dirname(dirname(plan)));
    expect(reviewsExtensions([homeStorePath()])).toEqual([]);
  });

  it("lists the primary plan's reviews and serves their diffs under /reviews/api/", async () => {
    const plan = planWithReview();
    const { prefix, label, handle } = reviewsExtension({ plan });
    expect({ prefix, label }).toEqual({ prefix: "/reviews", label: "reviews" });

    const reviews = await handle(at("/reviews/api/reviews"));
    expect(await reviews?.json()).toEqual({ "../reviews.local/example-7/review.json": { pr: { number: 7 } } });
    expect(await (await handle(at("/reviews/api/diff/example-7")))?.json()).toEqual([]);
    expect((await handle(at("/reviews/api/diff/example-8")))?.status).toBe(404);
  });

  it("logs reading into the run's folder, and leaves the page and other paths unanswered", async () => {
    const plan = planWithReview();
    const { handle } = reviewsExtension({ plan });
    const event = { at: "2026-12-21T10:00:00.000Z", action: "open", path: "a.ts", hunkIndex: 0, kind: "imports" };
    const posted = await handle(
      at("/reviews/api/reading/example-7", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(event),
      }),
    );
    expect(posted?.status).toBe(204);
    const log = readFileSync(join(plan, "..", ".attraverso", "reviews", "example-7", "reading.jsonl"), "utf8");
    expect(JSON.parse(log)).toEqual(event);
    // The viewer draws the page itself, so nothing outside the reviewer's routes is answered here.
    expect(await handle(at("/reviews/"))).toBeUndefined();
    expect(await handle(at("/reviews"))).toBeUndefined();
    expect(await handle(at("/api/store"))).toBeUndefined();
  });
});
