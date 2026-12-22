/**
 * A toast at the bottom of the viewer when a newer attraverso is out (`VIEW-82`, Alden, 2026-12-22): the new version
 * first, and how far behind the installed one is, since the number is what matters; a button copies the upgrade
 * command rather than printing it. "Don't show again" is kept in this browser by version, so the next release is
 * still told; the ×  hides it for this page only.
 *
 * The local host answers `/api/update` (`src/mcp/updateCheck.ts`); the hosted server and the dev server don't, and
 * anything but a notice that parses is no toast.
 */
import { useEffect, useState } from "react";
import { z } from "zod/mini";
import { readStoredText } from "./stored";

const noticeSchema = z.object({
  installed: z.string(),
  latest: z.string(),
  tag: z.string(),
  behind: z.number(),
  command: z.string(),
});
type UpdateNotice = z.infer<typeof noticeSchema>;

/** The version whose toast was turned down for good, in this browser. */
const SKIPPED_KEY = "attraverso.update.skipped";

async function fetchUpdateNotice(): Promise<UpdateNotice | null> {
  try {
    const response = await fetch("/api/update");
    if (!response.ok) return null;
    const parsed = z.nullable(noticeSchema).safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    // No such route (a host without one serves the page instead, which isn't JSON), or no network.
    return null;
  }
}

export function UpdateToast() {
  const [notice, setNotice] = useState<UpdateNotice | null>(null);
  // Whether the copy worked: null before a click, false when the browser refused the clipboard.
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void fetchUpdateNotice().then((found) => {
      if (live && found !== null && readStoredText(SKIPPED_KEY, z.string(), "") !== found.latest) setNotice(found);
    });
    return () => {
      live = false;
    };
  }, []);
  if (notice === null) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(notice.command);
      setCopied(true);
    } catch {
      // A browser that refuses the clipboard (a denied permission, a page not in focus): the command is shown as text
      // to select and copy by hand, since a tooltip can't be selected.
      setCopied(false);
    }
  };
  const skip = () => {
    try {
      localStorage.setItem(SKIPPED_KEY, notice.latest);
    } catch {
      // unavailable storage: hidden for this page only
    }
    setNotice(null);
  };
  const behind = notice.behind === 1 ? "1 release behind" : `${notice.behind} releases behind`;
  return (
    <div className="update-toast" role="status" aria-label="A newer attraverso">
      <div className="update-toast__text">
        <span>
          <strong>attraverso {notice.latest}</strong> is out
        </span>
        <span className="update-toast__sub">
          You have {notice.installed}, {behind}
        </span>
        {copied === false && <code className="update-toast__command">{notice.command}</code>}
      </div>
      <button className="update-toast__copy" onClick={copy} title={notice.command}>
        {copied === true ? "Copied" : "Copy update command"}
      </button>
      <button className="update-toast__skip" onClick={skip}>
        Don't show again
      </button>
      <button className="update-toast__close" onClick={() => setNotice(null)} aria-label="Close">
        ×
      </button>
    </div>
  );
}
