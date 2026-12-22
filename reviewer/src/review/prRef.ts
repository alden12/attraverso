/**
 * A PR named in text, and its GitHub URL: the one place that spells `https://github.com/<repo>/pull/<n>`, both ways, so
 * the link the app draws and the URL `start` takes cannot drift apart. Node-free, so the app imports it as the
 * pipeline does (`pipeline/target.ts`).
 */

export interface PrRef {
  /** `owner/name`, when the argument named one. */
  repo?: string;
  number: number;
}

/** The PR's page on GitHub. */
export const prUrl = (repo: string, number: number): string => `https://github.com/${repo}/pull/${number}`;

/** `123`, `owner/repo#123` or a `prUrl` (anything after the number ignored), or null. */
export function parsePrRef(text: string): PrRef | null {
  const bare = /^#?(\d+)$/.exec(text);
  if (bare) return { number: Number(bare[1]) };
  const named =
    /^([\w-]+\/[\w.-]+)#(\d+)$/.exec(text) ??
    /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(text);
  return named ? { repo: named[1]!, number: Number(named[2]) } : null;
}
