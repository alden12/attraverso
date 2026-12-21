import { useRef } from "react";
import { useCopy } from "./useCopy";
import { useReadProgress } from "./readProgress";
import { functionLine, type DiffLine, type Hunk } from "../diff/parseDiff";
import { changedRanges, noteParagraphs, segmentHunk, stripMarker, type Segment } from "../review/comments";
import { reReviewPrompt, useReview } from "./context";
import { Decision } from "./Decision";
import { Finding } from "./Finding";
import { highlightLine, languageOf } from "./highlight";
import {
  foldedFileSummary,
  foldedRuns,
  foldedWhole,
  foldReason,
  linesCount,
  previewShown,
  type FoldedRun,
} from "../review/model";
import type { Hint, Section } from "../review/schema";
import { keepingPlace } from "./keepPlace";
import { Prose } from "./Prose";
import { proseHtml } from "./backticks";
import { blockKey, commentId, commentsShownIn, fileId, fileShownCounts, isFolded, lineId } from "./state";

const ROW_CLASS: Record<DiffLine[0], string> = { "+": "add", "-": "del", " ": "ctx" };

const LANGUAGE_BADGE: Record<string, string> = { TypeScript: "TS", JavaScript: "JS", Python: "PY" };
const badgeFor = (language: string) => LANGUAGE_BADGE[language] ?? language.slice(0, 2).toUpperCase();

/**
 * A line in the reader's own language (FLOW-8). The reader turned translation on, so this is the line
 * to read: full strength, a border and the language's badge, with the real line greyed above it.
 */
function TranslationRow({ text, into }: { text: string; into: string }) {
  return (
    <tr className="xlate">
      <td className="num" />
      <td className="num" />
      <td className="sign">
        <span className="lang-badge" title={`The line above, in ${into}`}>
          {badgeFor(into)}
        </span>
      </td>
      <td className="code" dangerouslySetInnerHTML={{ __html: highlightLine(text, "typescript") }} />
    </tr>
  );
}

const lineRange = (numbers: (number | null)[]) => {
  const present = numbers.filter((number): number is number => number !== null);
  if (present.length === 0) return "";
  const [first, last] = [present[0], present.at(-1)];
  return first === last ? String(first) : `${first}–${last}`;
};

/**
 * A run of code comments read as prose, still marked as a comment. One the review picked as explaining
 * the change is drawn out. A `TS:` translation comment steps aside (`superseded`) while the review's
 * own translation of the block is showing, since that does its job.
 */
function NoteRow({
  path,
  hunk,
  hunkIndex,
  segment,
  explains,
  superseded,
}: {
  path: string;
  hunk: Hunk;
  hunkIndex: number;
  segment: Extract<Segment, { kind: "note" }>;
  explains: boolean;
  superseded: boolean;
}) {
  const { names } = useReview();
  const lines = segment.lineIndices.map((lineIndex) => hunk.lines[lineIndex]).filter((line) => line !== undefined);
  const texts = lines.map(([, , , text]) => text);
  const firstIndex = segment.lineIndices[0] ?? 0;
  const numbers = (
    <>
      <td className="num">{lineRange(lines.map(([, oldNumber]) => oldNumber))}</td>
      <td className="num">{lineRange(lines.map(([, , newNumber]) => newNumber))}</td>
      <td className="sign">{segment.sign}</td>
    </>
  );
  const rowClass = `note-row ${ROW_CLASS[segment.sign]}`;
  if (superseded) {
    return (
      <tr className={`${rowClass} superseded`} id={lineId(path, hunkIndex, firstIndex)}>
        {numbers}
        <td className="code">
          <span className="note-mark">//</span> TypeScript note from the code, shown as the translation below
        </td>
      </tr>
    );
  }
  const body = segment.translation ? (
    <pre className="note-code">{texts.map((text) => stripMarker(text)).join("\n")}</pre>
  ) : (
    noteParagraphs(texts).map((paragraph, index) => (
      <p key={index} dangerouslySetInnerHTML={{ __html: proseHtml(paragraph, languageOf(path), names) }} />
    ))
  );
  return (
    <tr className={`${rowClass}${explains ? " explains" : ""}`} id={lineId(path, hunkIndex, firstIndex)}>
      {numbers}
      <td className="code">
        <div className="note">
          <span className="note-mark">{explains ? "// Explains" : "//"}</span>
          <div className="note-body">{body}</div>
        </div>
      </td>
    </tr>
  );
}

/** A line, highlighted, with the part that changed in place marked (`changedRanges`). */
function lineHtml(text: string, language: string | null, names: RegExp, range: [number, number] | undefined): string {
  if (range === undefined) return highlightLine(text, language, names);
  const [start, end] = range;
  const part = (from: number, to: number) => (to > from ? highlightLine(text.slice(from, to), language, names) : "");
  return `${part(0, start)}<mark class="chg">${part(start, end)}</mark>${part(end, text.length)}`;
}

/**
 * Every fold's one row, so each says the same two things wherever it is (FLOW-4): that something is hidden, as its kind
 * and how many lines (`[…types · 12 lines]`), and what it was, as a summary or a preview of a highlighted line per thing
 * inside (FLOW-25). The whole row opens it, apart from a followable name in a preview, which follows as it does in code.
 */
function FoldRow({
  className = "",
  kind,
  lines,
  summary,
  preview = [],
  language = null,
  end,
  title,
  onClick,
}: {
  className?: string;
  kind: string;
  lines: number;
  summary?: string | undefined;
  preview?: string[];
  language?: string | null;
  /** Said at the row's end: what the hunk changed, how many blocks, or the action. */
  end?: string;
  title?: string;
  onClick: () => void;
}) {
  const { names } = useReview();
  const { shown, more } = previewShown(preview);
  return (
    <tr className={`fold ${className}`.trim()}>
      <td colSpan={4}>
        <div
          className="fold-row"
          onClick={(event) => {
            if (!(event.target as Element).closest(".follow")) onClick();
          }}
        >
          <button className="kind" title={title}>
            […{kind} · {linesCount(lines)}]
          </button>
          <div className="fold-body">
            {summary && <Prose text={summary} language={language} className="fold-summary" />}
            {shown.map((line, index) => (
              <code
                key={index}
                className="fold-preview"
                dangerouslySetInnerHTML={{ __html: highlightLine(line, language, names) }}
              />
            ))}
            {more > 0 && <span className="fold-more">and {more} more</span>}
          </div>
          {end && <span className="count">{end}</span>}
        </div>
      </td>
    </tr>
  );
}

/** A run of lines folded inside a block (a span, or what is far from a question): what it holds, which opens it. */
function GapRow({ run, language, onOpen }: { run: FoldedRun; language: string | null; onOpen: () => void }) {
  return (
    <FoldRow
      className="gap"
      kind={run.kind}
      lines={run.to - run.from}
      summary={run.summaryShown ? run.summary : undefined}
      preview={run.preview}
      language={language}
      onClick={onOpen}
    />
  );
}

/** Above a run the reader opened: what it was folded to, and a way to fold it back, as a block's own "fold" has. */
function RefoldRow({ run, language, onFold }: { run: FoldedRun; language: string | null; onFold: () => void }) {
  return (
    <FoldRow
      className="refold-run"
      kind={run.kind}
      lines={run.to - run.from}
      summary={run.summary}
      language={language}
      end="fold"
      title="Fold this back"
      onClick={onFold}
    />
  );
}

/** A storytelling heading inside a block, above the part it is about (FLOW-12). */
function SectionRow({ section, language }: { section: Section; language: string | null }) {
  const { state } = useReview();
  return (
    <tr className="section-row">
      <td colSpan={4}>
        <div className="section-title">
          <Prose text={section.title} language={language} />
        </div>
        {state.showWhy && section.why && (
          <div className="section-why">
            <Prose text={section.why} language={language} />
          </div>
        )}
      </td>
    </tr>
  );
}

/** A short hint above a line, at the code's indent, so it reads like a comment the review wrote. */
function HintRow({ hint, indent, language }: { hint: Hint; indent: string; language: string | null }) {
  return (
    <tr className="hint">
      <td className="num" />
      <td className="num" />
      <td className="sign" />
      <td className="code">
        {indent}
        <Prose text={hint.text} language={language} className="hint-text" />
      </td>
    </tr>
  );
}

/**
 * Where the code comments a PR adds or removes are hidden: a faint count at their indent, which shows the comments when
 * clicked. Without it the line numbers jump for no visible reason, and nothing says the author wrote more. Unchanged
 * comments go without one: they are context, and marking each made a small review mostly markers.
 */
function HiddenCommentRow({ count, sign, indent }: { count: number; sign: "+" | "-"; indent: string }) {
  const { dispatch } = useReview();
  return (
    <tr className="hidden-comment">
      <td className="num" />
      <td className="num" />
      <td className="sign" />
      <td className="code">
        {indent}
        <button onClick={() => dispatch({ type: "flip", flag: "showComments" })} title="Show the code's comments">
          {`// ${sign === "+" ? "+" : "−"}${count} comment line${count === 1 ? "" : "s"}`}
        </button>
      </td>
    </tr>
  );
}

function Lines({ path, hunk, hunkIndex }: { path: string; hunk: Hunk; hunkIndex: number }) {
  const { review, state, dispatch, names } = useReview();
  const language = languageOf(path);
  const translation = review.annotations.translation;
  const translations = state.translate ? translation?.lines[path] : undefined;
  const explains = review.annotations.blocks[path]?.[hunkIndex]?.explains ?? [];
  const commentsShown = commentsShownIn(review, state, path, hunkIndex);
  const changed = changedRanges(hunk);
  const hints = new Map(
    (review.annotations.blocks[path]?.[hunkIndex]?.hints ?? []).map((hint) => [hint.line, hint] as const),
  );
  const blockTranslated = hunk.lines.some(([sign, , newNumber]) => sign !== "-" && translations?.[String(newNumber)]);
  const commentsAfter = (lineIndices: number[]) =>
    review.annotations.comments.filter((comment) => {
      const anchor = review.commentAnchors[comment.id];
      return anchor?.path === path && anchor.hunkIndex === hunkIndex && lineIndices.includes(anchor.lineIndex);
    });
  const decisionsAfter = (lineIndices: number[]) =>
    review.annotations.decisions.filter((decision) => {
      const anchor = review.commentAnchors[decision.id];
      return anchor?.path === path && anchor.hunkIndex === hunkIndex && lineIndices.includes(anchor.lineIndex);
    });
  const decisionRows = (lineIndices: number[]) =>
    decisionsAfter(lineIndices).map((decision) => (
      <tr key={decision.id} className="comment-row" id={commentId(decision.id)}>
        <td colSpan={4}>
          <Decision decision={decision} />
        </td>
      </tr>
    ));
  const commentRows = (lineIndices: number[]) => [
    ...decisionRows(lineIndices),
    ...commentsAfter(lineIndices).map((comment) => (
      <tr key={comment.id} className="comment-row" id={commentId(comment.id)}>
        <td colSpan={4}>
          <Finding
            id={comment.id}
            kind={comment.kind}
            title={comment.title}
            language={language}
            recommendation={comment.recommendation}
            fix={comment.fix}
            item={comment.item}
          >
            <p>{comment.body}</p>
          </Finding>
        </td>
      </tr>
    )),
  ];
  const codeRows = (lineIndex: number) => {
    const line = hunk.lines[lineIndex];
    if (!line) return [];
    const [sign, oldNumber, newNumber, text] = line;
    const translated = sign !== "-" && newNumber !== null ? translations?.[String(newNumber)] : undefined;
    const hint = sign !== "-" && newNumber !== null ? hints.get(newNumber) : undefined;
    return [
      hint ? (
        <HintRow key={`hint-${lineIndex}`} hint={hint} indent={/^\s*/.exec(text)?.[0] ?? ""} language={language} />
      ) : null,
      <tr
        key={`line-${lineIndex}`}
        className={`${ROW_CLASS[sign]}${translated ? " translated" : ""}`}
        id={lineId(path, hunkIndex, lineIndex)}
      >
        <td className="num">{oldNumber ?? ""}</td>
        <td className="num">{newNumber ?? ""}</td>
        <td className="sign">{sign}</td>
        <td
          className="code"
          dangerouslySetInnerHTML={{ __html: lineHtml(text, language, names, changed.get(lineIndex)) }}
        />
      </tr>,
      translated && translation ? (
        <TranslationRow key={`xlate-${lineIndex}`} text={translated} into={translation.into} />
      ) : null,
      ...commentRows([lineIndex]),
    ];
  };
  const key = blockKey(path, hunkIndex);
  const allRuns = state.showAll ? [] : foldedRuns(review, path, hunkIndex);
  const runs = allRuns.filter((run) => !state.unfolded.has(`${key}:${run.from}`));
  const runAt = (lineIndex: number) => runs.find((run) => lineIndex >= run.from && lineIndex < run.to);
  // Runs the reader opened, each with a row above it to fold it back.
  const opened = allRuns.filter((run) => state.unfolded.has(`${key}:${run.from}`));
  const refolded = new Set<number>();
  const refoldFor = (from: number, to: number) =>
    opened
      .filter((run) => run.from >= from && run.from < to && !refolded.has(run.from))
      .map((run) => {
        refolded.add(run.from);
        return (
          <RefoldRow
            key={`refold-${run.from}`}
            run={run}
            language={language}
            onFold={() => dispatch({ type: "remove", set: "unfolded", key: `${key}:${run.from}` })}
          />
        );
      });
  // Each section is drawn once, above the first thing shown at or after its line: a line, a comment, or a fold.
  const sections = review.annotations.blocks[path]?.[hunkIndex]?.sections ?? [];
  const sectionIndex = new Map(
    sections.flatMap((section) => {
      const index = hunk.lines.findIndex(([sign, , newNumber]) => sign !== "-" && newNumber === section.line);
      return index === -1 ? [] : [[index, section] as const];
    }),
  );
  const drawnSections = new Set<number>();
  const sectionRows = (from: number, to: number) =>
    [...sectionIndex.entries()]
      .filter(([index]) => index >= from && index < to && !drawnSections.has(index))
      .map(([index, section]) => {
        drawnSections.add(index);
        return <SectionRow key={`section-${index}`} section={section} language={language} />;
      });
  // Each folded run is drawn once, as a row where its first hidden segment would have been.
  const drawn = new Set<number>();
  const gapFor = (run: FoldedRun) => {
    if (drawn.has(run.from)) return [];
    drawn.add(run.from);
    return [
      <GapRow
        key={`gap-${run.from}`}
        run={run}
        language={language}
        onOpen={() => dispatch({ type: "add", set: "unfolded", key: `${key}:${run.from}` })}
      />,
    ];
  };
  return segmentHunk(hunk, path).flatMap((segment) => {
    const first = segment.kind === "line" ? segment.lineIndex : (segment.lineIndices[0] ?? 0);
    const last = segment.kind === "line" ? segment.lineIndex : (segment.lineIndices.at(-1) ?? first);
    const run = runAt(first);
    if (run !== undefined) return [...sectionRows(run.from, run.to), ...gapFor(run)];
    // A comment introduces the code under it, so a section starting on the line after one is drawn above the comment.
    const headings = [
      ...sectionRows(first, segment.kind === "note" ? last + 2 : last + 1),
      ...refoldFor(first, last + 1),
    ];
    if (segment.kind === "line") return [...headings, ...codeRows(segment.lineIndex)];
    // Code comments are hidden unless asked for: the storytelling headings carry what is worth reading in them. A
    // comment a finding or decision is about shows, so the reader can see what it is about (android#39177: a decision
    // on what a KDoc said, with the KDoc hidden).
    const askedAbout = commentsAfter(segment.lineIndices).length + decisionsAfter(segment.lineIndices).length > 0;
    if (!commentsShown && !askedAbout) {
      const indent = /^\s*/.exec(hunk.lines[first]?.[3] ?? "")?.[0] ?? "";
      const sign = segment.sign;
      const marker =
        sign === " "
          ? []
          : [
              <HiddenCommentRow
                key={`hidden-${first}`}
                count={segment.lineIndices.length}
                sign={sign}
                indent={indent}
              />,
            ];
      return [...headings, ...marker, ...commentRows(segment.lineIndices)];
    }
    return [
      ...headings,
      <NoteRow
        key={`note-${segment.lineIndices[0]}`}
        path={path}
        hunk={hunk}
        hunkIndex={hunkIndex}
        segment={segment}
        explains={segment.firstNumber !== null && explains.includes(segment.firstNumber)}
        superseded={segment.translation && blockTranslated}
      />,
      ...commentRows(segment.lineIndices),
    ];
  });
}

const countChanges = (hunk: Hunk) => {
  const added = hunk.lines.filter(([sign]) => sign === "+").length;
  const removed = hunk.lines.filter(([sign]) => sign === "-").length;
  return [added ? `+${added}` : "", removed ? `−${removed}` : ""].filter(Boolean).join(" ");
};

/**
 * One block (a git hunk) under its heading and why (INTENT-2). A low-value block folds to one greyed
 * line naming its kind, so the code is still visibly there (FLOW-4).
 */
function BlockRows({ path, hunk, hunkIndex }: { path: string; hunk: Hunk; hunkIndex: number }) {
  const { review, state, dispatch, names } = useReview();
  const block = review.annotations.blocks[path]?.[hunkIndex];
  const key = blockKey(path, hunkIndex);
  const reason = foldReason(review, path, hunkIndex);
  const folded = isFolded(review, state, path, hunkIndex);
  const language = languageOf(path);
  // The review's own fold hides the block to one line naming its kind, as before (FLOW-4).
  if (block?.fold && folded) {
    return (
      <FoldRow
        kind={block.fold}
        lines={hunk.lines.length}
        summary={block.title}
        language={language}
        end={countChanges(hunk)}
        onClick={() => dispatch({ type: "add", set: "unfolded", key })}
      />
    );
  }
  const canRefold = reason !== null && !state.showAll && !folded;
  const context = functionLine(hunk);
  return (
    <>
      <tr className="block">
        <td colSpan={4}>
          <div className="block-title">
            <Prose text={block?.title ?? context} language={language} />
            {/* The function or class the block is in: code already, so drawn as code with no backticks. */}
            {context && (
              <code className="ctx" dangerouslySetInnerHTML={{ __html: highlightLine(context, language, names) }} />
            )}
            {canRefold && (
              <button className="refold" onClick={() => dispatch({ type: "remove", set: "unfolded", key })}>
                fold
              </button>
            )}
          </div>
          {state.showWhy && block?.why && (
            <div className="block-why">
              <span className="why-label">Why?</span> <Prose text={block.why} language={language} />
            </div>
          )}
        </td>
      </tr>
      {folded ? (
        // A default fold (a long new file, a large data change) keeps its heading and why: they are what to read.
        <FoldRow
          kind={reason ?? "folded"}
          lines={hunk.lines.length}
          summary="Show all"
          onClick={() => dispatch({ type: "add", set: "unfolded", key })}
        />
      ) : (
        <Lines path={path} hunk={hunk} hunkIndex={hunkIndex} />
      )}
    </>
  );
}

function PathLabel({ path }: { path: string }) {
  const parts = path.split("/");
  const dir = parts.slice(0, -1).join("/");
  return (
    <span className="path">
      {dir !== "" && <span className="dir">{dir}/</span>}
      {parts.at(-1)}
    </span>
  );
}

/**
 * A file changed after the review by commits it didn't look at again (a nit's fix, a plan-only commit, one past the
 * round): said on the file itself, never shown as if an agent had read it. Clicking copies what to ask Claude to review it.
 */
function ChangedSinceReview({ shas }: { shas: string[] }) {
  const [copied, copy] = useCopy();
  return (
    <button
      className="pill unreviewed"
      onClick={() => copy(reReviewPrompt())}
      title={`Changed after the review by ${shas.join(", ")}, which wasn't reviewed again. Click to copy what to ask Claude to review it.`}
    >
      {copied ? "prompt copied" : "changed during review"}
    </button>
  );
}

/** The key in `unfolded` that opens a folded file's one row into a row per block. */
const rowsKey = (path: string) => `${path}#rows`;

/** A file whose every block is folded, as one row: the kinds and how many, opening into a row per block. */
function FoldedFileRow({ path }: { path: string }) {
  const { review, dispatch } = useReview();
  const { kinds, shown, more, blocks } = foldedFileSummary(review, path);
  const lines = (review.files[path]?.hunks ?? []).reduce((total, hunk) => total + hunk.lines.length, 0);
  return (
    <FoldRow
      kind={kinds.join(", ")}
      lines={lines}
      summary={`${shown}${more}`}
      language={languageOf(path)}
      end={`${blocks} blocks`}
      onClick={() => dispatch({ type: "add", set: "unfolded", key: rowsKey(path) })}
    />
  );
}

/**
 * A file's changed lines left to read, against its own totals: "+12 (of 140)" once folds hide some, and just the
 * totals when everything shows (FLOW-19).
 */
export function FileStat({ path, compact = false }: { path: string; compact?: boolean }) {
  const { review, state } = useReview();
  const file = review.files[path];
  if (!file) return null;
  const shown = fileShownCounts(review, state, path);
  // The tree is narrow, so it says "+12/140" where the file's header has room for "+12 (of 140)".
  const of = (count: number, total: number) =>
    count < total ? <span className="of">{compact ? `/${total}` : ` (of ${total})`}</span> : null;
  return (
    <span className="stat" title="Changed lines left to read in this file, of its total">
      <span className="a">+{shown.added}</span>
      {of(shown.added, file.added)} <span className="d">−{shown.removed}</span>
      {of(shown.removed, file.removed)}
    </span>
  );
}

export function FileCard({ path }: { path: string }) {
  const { review, state, dispatch } = useReview();
  const section = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const file = review.files[path];
  const collapsed = state.collapsed.has(path);
  useReadProgress(section, bar, file !== undefined && !collapsed);
  if (!file) return null;
  // Every block folded by the review's own fold: one row for the file rather than one per block (#156's plan file drew
  // 29, many just "and closed"), until the reader opens it.
  const allFolded =
    foldedWhole(review, path) &&
    !state.unfolded.has(rowsKey(path)) &&
    file.hunks.every((_, hunkIndex) => isFolded(review, state, path, hunkIndex));
  return (
    <section className={`file${collapsed ? " collapsed" : ""}`} id={fileId(path)} ref={section}>
      <div className="file-head">
        {!collapsed && <div className="read-progress" ref={bar} aria-hidden="true" />}
        <button
          className="chev"
          aria-label={collapsed ? "Expand file" : "Collapse file"}
          onClick={() => keepingPlace(() => dispatch({ type: "toggle", set: "collapsed", key: path }), path)}
        >
          {collapsed ? "▸" : "▾"}
        </button>
        <PathLabel path={path} />
        {review.annotations.pr.changedSinceReview?.[path] && (
          <ChangedSinceReview shas={review.annotations.pr.changedSinceReview[path]} />
        )}
        <FileStat path={path} />
        <label>
          <input
            type="checkbox"
            checked={state.viewed.has(path)}
            onChange={(event) => {
              const viewed = event.target.checked;
              keepingPlace(() => dispatch({ type: "setViewed", path, viewed }), path);
            }}
          />{" "}
          Viewed
        </label>
      </div>
      {!collapsed && (
        <div className="scroll">
          <table className="diff">
            <tbody>
              {allFolded ? (
                <FoldedFileRow path={path} />
              ) : (
                file.hunks.map((hunk, hunkIndex) => (
                  <BlockRows key={hunkIndex} path={path} hunk={hunk} hunkIndex={hunkIndex} />
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A file that needs no review: one greyed line saying what it is and why (FLOW-3). */
export function GhostFile({ path, why }: { path: string; why: string }) {
  return (
    <section className="file ghost collapsed">
      <div className="file-head">
        <span className="chev">·</span>
        <PathLabel path={path} />
        <span className="ghost-note">{why}</span>
      </div>
    </section>
  );
}
