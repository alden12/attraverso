import { useReview } from "./context";
import { proseHtml } from "./backticks";

/**
 * A piece of the review's prose (a heading, a why, a hint, a fold's summary, a finding's title) with what it puts in
 * backticks drawn as code, in `language`: the file's, or null where the prose is about no one file. Text with no
 * backticks is drawn as the plain text it always was.
 */
export function Prose({
  text,
  language,
  className,
  followable = true,
}: {
  text: string;
  language: string | null;
  className?: string;
  /** False inside something clicked for its own sake (a row of the header's list), where a name would fight it. */
  followable?: boolean;
}) {
  const { names } = useReview();
  if (!text.includes("`")) return <span className={className}>{text}</span>;
  const html = proseHtml(text, language, followable ? names : undefined);
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
