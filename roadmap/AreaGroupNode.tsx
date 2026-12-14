import { useCallback, useMemo } from "react";
import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import type { AreaNode, OverviewNode } from "./graph";
import { pictureSvg, type Picture } from "./picture";
import { useZoomLabel } from "./ZoomFade";
import { STATUSES } from "../scripts/tickets";

/** The container box for one area (epic): a tinted, titled frame the area's item cards sit inside. Selecting
 *  it (click the frame/title) shows resize handles so the box can be sized by hand; dragging it moves the box
 *  and its children together.
 *
 *  `data-foreign` marks a box standing in for another project's items (`PROJ-11`) rather than holding this
 *  plan's: same frame, drawn as absent, and its title is the project key instead of an area prefix.
 *
 *  Collapsed (`VIEW-34`), the same frame holds a count per status instead of cards, and carries handles, since
 *  the edges of every card it stands for now end on it. Clicking it opens it back out (App). */
export function AreaGroupNode({ data, selected }: NodeProps<AreaNode>) {
  // The name, or the key where the plan gives it none; in full on hover, since one line may cut it short (`VIEW-79.2`).
  const label = named(data) ? data.name : data.area;
  if (data.collapsed !== undefined) {
    return (
      <div className="area-box area-box--collapsed" style={{ "--area": data.colour } as React.CSSProperties} title="Click to open this area">
        <Handle type="target" position={Position.Left} />
        <div className="area-box__title">
          <span className="area-box__name" title={label}>{label}</span>
          {named(data) && <span className="area-box__label">{data.area}</span>}
          <span className="area-box__count">{data.count}</span>
        </div>
        <div className="area-box__summary">
          {data.collapsed.byStatus.map(([status, count]) => (
            <span key={status} className="area-box__status" style={{ color: STATUSES[status].colour }} title={status}>
              {STATUSES[status].icon} {count}
            </span>
          ))}
        </div>
        <Handle type="source" position={Position.Right} />
      </div>
    );
  }
  return (
    <div
      className="area-box"
      data-foreign={data.foreign === true && data.nested === undefined}
      data-nested={data.nested !== undefined}
      title={data.nested !== undefined ? `The ${data.name ?? data.nested} plan, nested in this one: click a card to open it there` : undefined}
      style={{ "--area": data.colour } as React.CSSProperties}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={220}
        minHeight={120}
        lineClassName="box-resize-line"
        handleClassName="box-resize-handle"
      />
      {/* Zoomed out, a nested plan's name is its overview node's (`AreaOverviewNode`), drawn large above the plan's
          own areas; close up it is this title, like an area's. */}
      {/* A nested plan's box takes the lines to its cards that aren't drawn (`VIEW-63.2`). */}
      {data.nested !== undefined && <Handle type="target" position={Position.Left} />}
      {data.nested !== undefined && <Handle type="source" position={Position.Right} />}
      {data.picture !== undefined && <AreaPicture picture={data.picture} />}
      <div className="area-box__title">
        {/* The name leads, in the area's colour, with the key it goes by on refs after it; the key alone where the
            plan gives it no name. */}
        <span className="area-box__name" title={label}>{label}</span>
        {named(data) && <span className="area-box__label">{data.area}</span>}
        <span className="area-box__count">{data.count}</span>
      </div>
    </div>
  );
}

/**
 * An area's cards as one picture, for when they are too small to read (`VIEW-78`, see `picturesOf`): an image of an SVG
 * rather than SVG elements, so a few hundred cards are one element on the page, with nothing for React to render or the
 * browser to restyle as the fade changes, and faded as the cards are. Never takes a click: a click far out lands on the
 * area, as it did on the faded cards.
 */
function AreaPicture({ picture }: { picture: Picture }) {
  const src = useMemo(() => `data:image/svg+xml,${encodeURIComponent(pictureSvg(picture))}`, [picture]);
  return <img className="area-picture" src={src} width={picture.width} height={picture.height} alt="" draggable={false} />;
}

/**
 * A nested plan's name (`VIEW-63.2`), as a layer over its box so its own areas never cover it, holding its size on
 * screen as the graph zooms out (scaled by the zoom `ZoomFade` writes), so the box still says whose plan it is.
 *
 * Shrunk to the box's width rather than cut off, which needs its width in ems: measured from the label as laid out
 * (`--ems`), since everything in it is sized in ems and so the measure holds at any font size. An estimate from the
 * character count stood in before, and had to allow for wide letters, so most names shrank well short of the box.
 * It stops shrinking at twice the box's own title, where a long name is cut off with an ellipsis (the CSS).
 */
function NestedPlanTitle({ name, count }: { name: string; count: number }) {
  const zoomLabel = useZoomLabel();
  const label = useCallback(
    (element: HTMLElement | null) => {
      zoomLabel(element);
      if (element === null) return;
      // Its whole width, the name's cut-off part included, so the fit is worked out from what it says, not from
      // what it showed at the last size.
      const name = element.firstElementChild as HTMLElement | null;
      const overflow = name === null ? 0 : name.scrollWidth - name.clientWidth;
      const width = (element.offsetWidth + overflow) / parseFloat(getComputedStyle(element).fontSize);
      // Nothing laid out (a test's document, or a hidden box): left to the CSS's estimate rather than divided by 0.
      if (width > 0) element.style.setProperty("--ems", width.toFixed(3));
    },
    // Measured again when what it says changes (a new callback is a new call from React).
    [zoomLabel, name, count],
  );
  return (
    <div className="area-box__project-frame">
      <div className="area-box__project" ref={label} style={{ "--length": name.length + String(count).length + 2 } as React.CSSProperties}>
        <span className="area-box__name">{name}</span>
        <span className="area-box__count">{count}</span>
      </div>
    </div>
  );
}

/** Whether the plan gives the area a name of its own, rather than the key it would otherwise be called. */
const named = (data: AreaNode["data"]): data is AreaNode["data"] & { name: string } => data.name !== undefined && data.name !== data.area;

/**
 * What an open area is, for when its cards are too small to read (`VIEW-52`): its name large, a progress bar and
 * counts by status, and its description. A node of its own over the frame (see `OverviewNode`), faded in by
 * `--overview`, which the graph sets from the zoom; always mounted, so the fade is a style and never a re-render.
 */
export function AreaOverviewNode({ data }: NodeProps<OverviewNode>) {
  if (data.nested !== undefined) return <NestedPlanTitle name={data.name ?? data.nested} count={data.count} />;
  if (data.byStatus === undefined) return null;
  const title = named(data) ? data.name : data.area;
  return (
    <div className="area-overview" style={{ "--area": data.colour } as React.CSSProperties} aria-hidden="true">
      <div className="area-box__overview">
        {/* Sized to fit its own length: about 0.6em a character, so a font of 140cqw over the length fills most of
            the width, capped by height for a wide, short frame and in pixels for a huge one. */}
        <div className="area-box__overview-name" style={{ fontSize: `min(${140 / Math.max(title.length, 3)}cqw, 30cqh, 110px)` }}>
          {title}
        </div>
        {named(data) && <div className="area-box__overview-key">{data.area}</div>}
        <div className="area-box__overview-bar">
          {data.byStatus.map(([status, count]) => (
            <span key={status} style={{ flexGrow: count, background: STATUSES[status].colour }} />
          ))}
        </div>
        <div className="area-box__overview-counts">
          {data.byStatus.map(([status, count]) => (
            <span key={status} style={{ color: STATUSES[status].colour }}>
              {STATUSES[status].icon} {count}
            </span>
          ))}
        </div>
        {data.description !== undefined && data.description !== null && <div className="area-box__overview-description">{data.description}</div>}
      </div>
    </div>
  );
}
