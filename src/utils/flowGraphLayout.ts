import type { FeatureWalkthrough, GraphEdge, GraphNode, WalkthroughPhase } from '../types/graphify';

export interface PositionedFlowNode {
  renderId: string;
  originalNodeId: string;
  label: string;
  sourceFile?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  stepIndex: number | null;
  phase: WalkthroughPhase | null;
  row: number;
  col: number;
  isContext: boolean;
}

export interface SpineFlowEdge {
  id: string;
  fromRenderId: string;
  toRenderId: string;
  toStepIndex: number;
  label: string;
}

export interface ContextFlowEdge {
  id: string;
  fromRenderId: string;
  toRenderId: string;
  label: string;
  anchorStepIndex: number;
}

export interface ComputedFlowLayout {
  nodes: PositionedFlowNode[];
  spineEdges: SpineFlowEdge[];
  contextEdges: ContextFlowEdge[];
  width: number;
  height: number;
  colsPerRow: number;
  totalRows: number;
}

export const PRIMARY_NODE_W = 192;
export const PRIMARY_NODE_H = 74;
export const CONTEXT_NODE_W = 152;
export const CONTEXT_NODE_H = 40;

const COL_GAP = 264;
const ROW_GAP = 166;
const CONTEXT_TRACK_OFFSET_Y = 116;
const CONTEXT_MIN_DX = 172;
const PAD_X = 56;
const PAD_Y = 48;

function findFreeTrackX(desiredX: number, occupiedXs: number[], minDx: number): number {
  const isFree = (candidate: number) => occupiedXs.every((ox) => Math.abs(ox - candidate) >= minDx);
  if (isFree(desiredX)) {
    occupiedXs.push(desiredX);
    return desiredX;
  }

  for (let ring = 1; ring <= 8; ring++) {
    const rightCandidate = desiredX + ring * minDx;
    if (isFree(rightCandidate)) {
      occupiedXs.push(rightCandidate);
      return rightCandidate;
    }
    const leftCandidate = desiredX - ring * minDx;
    if (isFree(leftCandidate)) {
      occupiedXs.push(leftCandidate);
      return leftCandidate;
    }
  }

  const maxExisting = occupiedXs.length > 0 ? Math.max(...occupiedXs) : desiredX;
  const fallback = maxExisting + minDx;
  occupiedXs.push(fallback);
  return fallback;
}

/**
 * Computes an orderly, zero-overlap RTL serpentine flow layout for FeatureWalkthrough steps
 * and optional outer-track context nodes.
 */
export function computeWalkthroughFlowLayout(
  walkthrough: FeatureWalkthrough,
  options?: { showContextNodes?: boolean }
): ComputedFlowLayout {
  const showContextNodes = options?.showContextNodes ?? true;
  const steps = walkthrough.steps;
  const nodeById = new Map<string, GraphNode>(
    walkthrough.subgraphNodes.map((n) => [n.id, n])
  );

  const totalSteps = steps.length;
  const colsPerRow =
    totalSteps <= 4 ? Math.max(1, totalSteps) : totalSteps <= 6 ? 3 : 4;
  const totalRows = Math.max(1, Math.ceil(totalSteps / colsPerRow));

  const primaryNodes: PositionedFlowNode[] = [];
  const primaryByRenderId = new Map<string, PositionedFlowNode>();
  const firstStepRenderByOriginalId = new Map<string, string>();
  const stepRenderIds: string[] = [];

  steps.forEach((step, idx) => {
    const row = Math.floor(idx / colsPerRow);
    const posInRow = idx % colsPerRow;
    // Persian RTL reading order: even rows flow Right -> Left; odd rows turn Left -> Right cleanly
    const col = row % 2 === 0 ? colsPerRow - 1 - posInRow : posInRow;

    const x = col * COL_GAP;
    const y = row * ROW_GAP;
    const renderId = `step-${idx}`;
    const gNode = nodeById.get(step.nodeId);

    const node: PositionedFlowNode = {
      renderId,
      originalNodeId: step.nodeId,
      label: step.symbolName || gNode?.label || step.title,
      sourceFile: step.filePath || gNode?.source_file,
      x,
      y,
      width: PRIMARY_NODE_W,
      height: PRIMARY_NODE_H,
      stepIndex: idx,
      phase: step.phase,
      row,
      col,
      isContext: false,
    };

    primaryNodes.push(node);
    primaryByRenderId.set(renderId, node);
    stepRenderIds.push(renderId);
    if (!firstStepRenderByOriginalId.has(step.nodeId)) {
      firstStepRenderByOriginalId.set(step.nodeId, renderId);
    }
  });

  // Strict sequential spine edges following step order (never jumping backward or skipping steps)
  const spineEdges: SpineFlowEdge[] = [];
  for (let i = 1; i < steps.length; i++) {
    const prevRenderId = stepRenderIds[i - 1];
    const currRenderId = stepRenderIds[i];
    const prevStep = steps[i - 1];
    const currStep = steps[i];

    const matchingGraphEdge: GraphEdge | undefined = walkthrough.subgraphEdges.find(
      (e) =>
        (e.from === prevStep.nodeId && e.to === currStep.nodeId) ||
        (e.from === currStep.nodeId && e.to === prevStep.nodeId)
    );

    spineEdges.push({
      id: `spine-${i}-${prevRenderId}-${currRenderId}`,
      fromRenderId: prevRenderId,
      toRenderId: currRenderId,
      toStepIndex: i,
      label: currStep.edgeLabel || matchingGraphEdge?.label || 'calls',
    });
  }

  // Place collision-free context nodes in dedicated outer top/bottom tracks
  const contextNodes: PositionedFlowNode[] = [];
  const contextEdges: ContextFlowEdge[] = [];

  if (showContextNodes && totalSteps > 0) {
    const stepOriginalIds = new Set(steps.map((s) => s.nodeId));
    const candidates: Array<{
      node: GraphNode;
      anchor: PositionedFlowNode;
      edgeLabel: string;
      edgeDirection: 'incoming' | 'outgoing';
    }> = [];

    for (const gNode of walkthrough.subgraphNodes) {
      if (stepOriginalIds.has(gNode.id)) continue;
      if (candidates.length >= 8) break;

      const linkedEdge = walkthrough.subgraphEdges.find(
        (e) =>
          (e.from === gNode.id && firstStepRenderByOriginalId.has(e.to)) ||
          (e.to === gNode.id && firstStepRenderByOriginalId.has(e.from))
      );
      if (!linkedEdge) continue;

      const isIncoming = firstStepRenderByOriginalId.has(linkedEdge.to) && linkedEdge.from === gNode.id;
      const anchorOrigId = isIncoming ? linkedEdge.to : linkedEdge.from;
      const anchorRenderId = firstStepRenderByOriginalId.get(anchorOrigId);
      const anchor = anchorRenderId ? primaryByRenderId.get(anchorRenderId) : undefined;
      if (!anchor) continue;

      candidates.push({
        node: gNode,
        anchor,
        edgeLabel: linkedEdge.label || 'related',
        edgeDirection: isIncoming ? 'incoming' : 'outgoing',
      });
    }

    const topTrackXs: number[] = [];
    const bottomTrackXs: number[] = [];
    const topY = -CONTEXT_TRACK_OFFSET_Y;
    const bottomY = (totalRows - 1) * ROW_GAP + CONTEXT_TRACK_OFFSET_Y;

    candidates.forEach((cand, cIdx) => {
      const useTopTrack =
        totalRows === 1 ? cIdx % 2 === 0 : cand.anchor.row === 0;
      const trackXs = useTopTrack ? topTrackXs : bottomTrackXs;
      const placedX = findFreeTrackX(cand.anchor.x, trackXs, CONTEXT_MIN_DX);
      const placedY = useTopTrack ? topY : bottomY;
      const renderId = `ctx-${cand.node.id}`;

      contextNodes.push({
        renderId,
        originalNodeId: cand.node.id,
        label: cand.node.label,
        sourceFile: cand.node.source_file,
        x: placedX,
        y: placedY,
        width: CONTEXT_NODE_W,
        height: CONTEXT_NODE_H,
        stepIndex: null,
        phase: null,
        row: useTopTrack ? -1 : totalRows,
        col: cand.anchor.col,
        isContext: true,
      });

      contextEdges.push({
        id: `ctx-edge-${cIdx}-${renderId}`,
        fromRenderId: cand.edgeDirection === 'incoming' ? renderId : cand.anchor.renderId,
        toRenderId: cand.edgeDirection === 'incoming' ? cand.anchor.renderId : renderId,
        label: cand.edgeLabel,
        anchorStepIndex: cand.anchor.stepIndex ?? 0,
      });
    });
  }

  const allNodes = [...primaryNodes, ...contextNodes];
  if (allNodes.length === 0) {
    return {
      nodes: [],
      spineEdges: [],
      contextEdges: [],
      width: 780,
      height: 440,
      colsPerRow,
      totalRows,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of allNodes) {
    minX = Math.min(minX, n.x - n.width / 2);
    maxX = Math.max(maxX, n.x + n.width / 2);
    minY = Math.min(minY, n.y - n.height / 2);
    maxY = Math.max(maxY, n.y + n.height / 2);
  }

  const rawWidth = maxX - minX + PAD_X * 2;
  const rawHeight = maxY - minY + PAD_Y * 2;
  const width = Math.max(760, rawWidth);
  const height = Math.max(420, rawHeight);

  // Center diagram neatly inside canvas if minimum width/height is larger than content
  const extraX = (width - rawWidth) / 2;
  const extraY = (height - rawHeight) / 2;
  const shiftX = PAD_X - minX + extraX;
  const shiftY = PAD_Y - minY + extraY;

  const shiftedNodes = allNodes.map((n) => ({
    ...n,
    x: Math.round(n.x + shiftX),
    y: Math.round(n.y + shiftY),
  }));

  return {
    nodes: shiftedNodes,
    spineEdges,
    contextEdges,
    width: Math.round(width),
    height: Math.round(height),
    colsPerRow,
    totalRows,
  };
}

export interface ConnectorPathGeometry {
  d: string;
  labelX: number;
  labelY: number;
}

/**
 * Generates crisp border-to-border SVG paths between cards without overlapping card bodies.
 */
export function makeStepConnectorPath(
  a: PositionedFlowNode,
  b: PositionedFlowNode
): ConnectorPathGeometry {
  const dx = b.x - a.x;
  const dy = b.y - a.y;

  // Same horizontal row (straight border-to-border connector)
  if (Math.abs(dy) < 12) {
    const dirX = dx >= 0 ? 1 : -1;
    const startX = a.x + dirX * (a.width / 2 + 2);
    const endX = b.x - dirX * (b.width / 2 + 4);
    return {
      d: `M ${startX} ${a.y} L ${endX} ${b.y}`,
      labelX: Math.round((startX + endX) / 2),
      labelY: Math.round(a.y - 16),
    };
  }

  // Same column vertical turn between Row N and Row N+1
  if (Math.abs(dx) < 12) {
    const dirY = dy >= 0 ? 1 : -1;
    const startY = a.y + dirY * (a.height / 2 + 2);
    const endY = b.y - dirY * (b.height / 2 + 4);
    return {
      d: `M ${a.x} ${startY} L ${b.x} ${endY}`,
      labelX: Math.round(a.x),
      labelY: Math.round((startY + endY) / 2),
    };
  }

  // Clean vertical-exit S-curve (used primarily for outer-track context connectors)
  const dirY = dy >= 0 ? 1 : -1;
  const startY = a.y + dirY * (a.height / 2 + 2);
  const endY = b.y - dirY * (b.height / 2 + 4);
  const midY = (startY + endY) / 2;

  return {
    d: `M ${a.x} ${startY} C ${a.x} ${midY}, ${b.x} ${midY}, ${b.x} ${endY}`,
    labelX: Math.round((a.x + b.x) / 2),
    labelY: Math.round(midY),
  };
}
