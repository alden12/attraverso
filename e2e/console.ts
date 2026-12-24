import { expect, test as base } from "@playwright/test";

/**
 * Every e2e test fails on a console error or warning it did not expect, or on an uncaught error. A React warning (a
 * duplicate `key`, an update on an unmounted component) is a bug even when every assertion passes, and one sat in the
 * item pane's stacked lists through a whole pull request because nothing read the console (CLAUDE.md's rule on it).
 * A rule someone has to remember is weaker than a test that fails, so the specs import `test` from here.
 *
 * `IGNORED` is what the harness itself causes, never the viewer: keep it to that. A test that means to provoke an
 * error (a refused write, a missing file) lists what it expects with `allowConsole`, scoped to that test.
 */
const IGNORED: RegExp[] = [
  // Vite's socket is off under the suite (`E2E_NO_WS`, `site/vite.config.ts` says why), and its client still tries
  // it on every page and logs the failure, then fails to forward that log to the server over the same socket.
  /^WebSocket connection to 'ws:\/\/localhost:\d+\/\?token=/,
  /^\[vite\] failed to connect to websocket/,
  /^Failed to send error to Vite server/,
];

interface ConsoleFixtures {
  /** Patterns this test expects in the console, on top of `IGNORED`. */
  allowConsole: (...patterns: RegExp[]) => void;
}

interface Internal {
  allowedConsole: RegExp[];
  consoleGuard: void;
}

export const test = base.extend<ConsoleFixtures & Internal>({
  allowedConsole: async ({}, use) => use([]),
  allowConsole: async ({ allowedConsole }, use) => use((...patterns) => allowedConsole.push(...patterns)),
  consoleGuard: [
    async ({ page, allowedConsole }, use) => {
      const seen: { kind: string; text: string }[] = [];
      page.on("console", (message) => {
        if (message.type() !== "error" && message.type() !== "warning") return;
        // A failed load names no file in its text, only in its location.
        const text = message.text();
        seen.push({ kind: message.type(), text: text.startsWith("Failed to load resource") ? `${text} (${message.location().url})` : text });
      });
      page.on("pageerror", (error) => seen.push({ kind: "uncaught", text: error.stack ?? String(error) }));
      await use();
      const unexpected = seen
        .filter(({ text }) => ![...IGNORED, ...allowedConsole].some((pattern) => pattern.test(text)))
        .map(({ kind, text }) => `${kind}: ${text}`);
      expect(unexpected, "console errors and warnings this test did not expect").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
