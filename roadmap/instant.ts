/** When something happened, "2 Dec 2026, 14:05", in the reader's own time zone, as it is an instant rather than a day. */
export const fmtInstant = (at: string): string =>
  new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
