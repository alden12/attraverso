/**
 * The border round the plan shown while a nested plan is ticked (`FrameNode` in graph.ts): only an edge, so the
 * nested plans packed outside it read as staying out of another plan's space rather than ignoring free room in it.
 */
export function PlanFrameView() {
  return <div className="plan-frame" />;
}
