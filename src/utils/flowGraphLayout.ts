import type {
  FeatureWalkthrough,
  FlowEdgeKind,
  FlowLayerKind,
  GraphEdge,
  GraphNode,
  WalkthroughPhase,
  WalkthroughStep,
} from '../types/graphify';

export interface PositionedFlowNode {
  renderId: string;
  originalNodeId: string;
  /** Primary beginner-friendly headline (Persian step.title for primary nodes) */
  title: string;
  /** Technical symbol identifier (secondary mono display) */
  label: string;
  sourceFile?: string;
  layerKind: FlowLayerKind;
  ioHint?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  stepIndex: number | null;
  phase: WalkthroughPhase | null;
  row: number;
  col: number;
  isContext: boolean;
  contextReason?: string;
  linkedStepIndex?: number;
}

export interface SpineFlowEdge {
  id: string;
  fromRenderId: string;
  toRenderId: string;
  toStepIndex: number;
  label: string;
  edgeKind: FlowEdgeKind;
  isBranchExtra?: boolean;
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
  hasBranching: boolean;
}

export const PRIMARY_NODE_W = 246;
export const PRIMARY_NODE_H = 110;
export const CONTEXT_NODE_W = 188;
export const CONTEXT_NODE_H = 54;

const COL_GAP = 334;
const ROW_GAP = 212;
const CONTEXT_TRACK_OFFSET_Y = 152;
const CONTEXT_MIN_DX = 210;
const PAD_X = 68;
const PAD_Y = 58;

const HAS_PERSIAN_RE = /[\u0600-\u06FF]/;

const LAYER_LABELS: Record<FlowLayerKind, string> = {
  ui: 'رابط کاربری',
  api: 'مسیر / API',
  validation: 'اعتبارسنجی',
  logic: 'منطق برنامه',
  db: 'دیتابیس',
  cache: 'حافظه کش',
  external: 'سرویس بیرونی',
};

export function getFlowLayerLabel(layer: FlowLayerKind): string {
  return LAYER_LABELS[layer] ?? LAYER_LABELS.logic;
}

export function inferStepLayerKind(
  step: Partial<WalkthroughStep>,
  gNode?: GraphNode
): FlowLayerKind {
  if (step.layerKind) return step.layerKind;
  const hay = `${step.filePath || gNode?.source_file || ''} ${step.symbolName || gNode?.label || ''} ${step.title || ''}`.toLowerCase();

  if (/(?:prisma|mongoose|drizzle|typeorm|knex|sql|postgres|mongo|sqlite|repo|repository|model|schema|db|database|query|insert|update|delete|find|دیتابیس|پایگاه|ذخیره|کوئری)/i.test(hay)) {
    return 'db';
  }
  if (/(?:redis|cache|memo|lru|sessionstore|کش|حافظه موقت)/i.test(hay)) {
    return 'cache';
  }
  if (/(?:validat|zod|yup|joi|guard|auth|jwt|token|permission|rbac|sanitiz|verify|check|middleware|اعتبارسنجی|مجوز|احراز|بررسی)/i.test(hay)) {
    return 'validation';
  }
  if (/(?:fetch|axios|openai|gemini|anthropic|stripe|smtp|mailer|twilio|webhook|sdk|http|external|client|ارسال ایمیل|پیامک|پرداخت|وب‌هوک|سرویس بیرونی)/i.test(hay)) {
    return 'external';
  }
  if (/(?:route|router|api|endpoint|controller|handler|loader|action|server|express|fastapi|django|urls|گام ورود|کنترلر|درخواست)/i.test(hay)) {
    return 'api';
  }
  if (/(?:\.tsx$|\.jsx$|\.vue$|\.svelte$|component|page|screen|modal|button|form|view|ui|صفحه|فرم|رابط|نمایش)/i.test(hay)) {
    return 'ui';
  }
  return 'logic';
}

export function translateEdgeLabelToPersian(
  rawLabel: string | undefined,
  targetLayer: FlowLayerKind,
  edgeKind: FlowEdgeKind = 'sequential'
): string {
  const cleaned = (rawLabel ?? '').trim();
  if (cleaned && HAS_PERSIAN_RE.test(cleaned)) {
    return cleaned.length > 30 ? `${cleaned.slice(0, 28)}…` : cleaned;
  }

  if (edgeKind === 'error') return 'مسیر خطا / جایگزین';
  if (edgeKind === 'parallel') return 'اجرای موازی';
  if (edgeKind === 'return') return 'بازگشت نتیجه';

  const lower = cleaned.toLowerCase();
  if (lower === 'imports_from' || lower === 'imports' || lower === 'import') {
    return 'استفاده از ماژول';
  }
  if (lower === 'references' || lower === 'reference') {
    return 'ارجاع به تعریف';
  }
  if (lower === 'declares' || lower === 'contains') {
    return 'شامل بخش';
  }
  if (lower === 'related') {
    return 'وابستگی مرتبط';
  }

  if (targetLayer === 'db') return 'خواندن / ذخیره داده';
  if (targetLayer === 'validation') return 'بررسی و اعتبارسنجی';
  if (targetLayer === 'cache') return 'بررسی حافظه کش';
  if (targetLayer === 'external') return 'ارتباط با سرویس بیرونی';
  if (targetLayer === 'api') return 'ارسال درخواست';
  if (targetLayer === 'ui') return 'به‌روزرسانی نمایش';
  if (edgeKind === 'branch') return 'انشعاب شرطی';
  return 'فراخوانی گام بعد';
}

function findFreeTrackX(desiredX: number, occupiedXs: number[], minDx: number): number {
  const isFree = (candidate: number) => occupiedXs.every((ox) => Math.abs(ox - candidate) >= minDx);
  if (isFree(desiredX)) {
    occupiedXs.push(desiredX);
    return desiredX;
  }

  for (let ring = 1; ring <= 10; ring++) {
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

function detectBranching(steps: WalkthroughStep[]): {
  hasBranching: boolean;
  parentIndexByStep: number[];
} {
  const parentIndexByStep: number[] = [];
  const lastIndexByNodeId = new Map<string, number>();
  const childrenCountByParent = new Map<number, number>();
  let explicitNonSequential = false;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (i === 0) {
      parentIndexByStep.push(-1);
    } else {
      let parentIdx = i - 1;
      if (step.fromNodeId && step.fromNodeId !== step.nodeId && lastIndexByNodeId.has(step.fromNodeId)) {
        parentIdx = lastIndexByNodeId.get(step.fromNodeId)!;
      }
      parentIndexByStep.push(parentIdx);
      childrenCountByParent.set(parentIdx, (childrenCountByParent.get(parentIdx) ?? 0) + 1);
      if (
        step.edgeKind === 'branch' ||
        step.edgeKind === 'error' ||
        step.edgeKind === 'parallel' ||
        step.edgeKind === 'return'
      ) {
        explicitNonSequential = true;
      }
    }
    lastIndexByNodeId.set(step.nodeId, i);
  }

  const hasFork = Array.from(childrenCountByParent.values()).some((count) => count >= 2);
  return {
    hasBranching: explicitNonSequential || hasFork,
    parentIndexByStep,
  };
}

/**
 * Computes an orderly, zero-overlap beginner-first RTL flow layout for FeatureWalkthrough steps.
 * - Sequential chains use a crisp RTL serpentine S-flow (<=4 in one row, 5-6 in 3x2, 7+ in 4 cols).
 * - Branching/error/parallel chains automatically switch to a real topological layered DAG so
 *   decisions, fallback paths, and parallel calls are immediately visible instead of flattened.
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
  const { hasBranching, parentIndexByStep } = detectBranching(steps);

  const primaryNodes: PositionedFlowNode[] = [];
  const primaryByRenderId = new Map<string, PositionedFlowNode>();
  const firstStepRenderByOriginalId = new Map<string, string>();
  const stepRenderIds: string[] = [];

  let colsPerRow = totalSteps <= 4 ? Math.max(1, totalSteps) : totalSteps <= 6 ? 3 : 4;
  let totalRows = Math.max(1, Math.ceil(totalSteps / colsPerRow));

  if (!hasBranching) {
    steps.forEach((step, idx) => {
      const row = Math.floor(idx / colsPerRow);
      const posInRow = idx % colsPerRow;
      // Persian RTL reading order: even rows flow Right -> Left; odd rows turn Left -> Right cleanly
      const col = row % 2 === 0 ? colsPerRow - 1 - posInRow : posInRow;

      const x = col * COL_GAP;
      const y = row * ROW_GAP;
      const renderId = `step-${idx}`;
      const gNode = nodeById.get(step.nodeId);
      const layerKind = inferStepLayerKind(step, gNode);

      const node: PositionedFlowNode = {
        renderId,
        originalNodeId: step.nodeId,
        title: step.title || step.symbolName || gNode?.label || `گام ${idx + 1}`,
        label: step.symbolName || gNode?.label || step.title,
        sourceFile: step.filePath || gNode?.source_file,
        layerKind,
        ioHint: step.ioHint,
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
  } else {
    // True topological layered DAG layout (parent layer + 1, siblings fanned horizontally without overlap)
    const layerOf = new Array<number>(totalSteps).fill(0);
    for (let i = 1; i < totalSteps; i++) {
      const parentIdx = parentIndexByStep[i];
      if (parentIdx >= 0 && parentIdx < i) {
        layerOf[i] = layerOf[parentIdx] + 1;
      } else {
        layerOf[i] = layerOf[i - 1] + 1;
      }
    }

    const maxLayer = Math.max(0, ...layerOf);
    totalRows = maxLayer + 1;
    const layers: number[][] = Array.from({ length: totalRows }, () => []);
    for (let i = 0; i < totalSteps; i++) {
      layers[layerOf[i]].push(i);
    }

    colsPerRow = Math.max(1, ...layers.map((l) => l.length));

    const tempNodes = new Array<PositionedFlowNode>(totalSteps);
    for (let r = 0; r < layers.length; r++) {
      const rowSteps = layers[r];
      const rowSpan = (rowSteps.length - 1) * COL_GAP;
      const startRightX = rowSpan / 2;

      rowSteps.forEach((stepIdx, posInRow) => {
        const step = steps[stepIdx];
        const x = startRightX - posInRow * COL_GAP; // RTL: first sibling on the right
        const y = r * ROW_GAP;
        const renderId = `step-${stepIdx}`;
        const gNode = nodeById.get(step.nodeId);
        const layerKind = inferStepLayerKind(step, gNode);

        tempNodes[stepIdx] = {
          renderId,
          originalNodeId: step.nodeId,
          title: step.title || step.symbolName || gNode?.label || `گام ${stepIdx + 1}`,
          label: step.symbolName || gNode?.label || step.title,
          sourceFile: step.filePath || gNode?.source_file,
          layerKind,
          ioHint: step.ioHint,
          x,
          y,
          width: PRIMARY_NODE_W,
          height: PRIMARY_NODE_H,
          stepIndex: stepIdx,
          phase: step.phase,
          row: r,
          col: rowSteps.length - 1 - posInRow,
          isContext: false,
        };
        stepRenderIds[stepIdx] = renderId;
        primaryByRenderId.set(renderId, tempNodes[stepIdx]);
        if (!firstStepRenderByOriginalId.has(step.nodeId)) {
          firstStepRenderByOriginalId.set(step.nodeId, renderId);
        }
      });
    }

    for (let i = 0; i < totalSteps; i++) {
      primaryNodes.push(tempNodes[i]);
    }
  }

  // Build flow edges: real parent edges when branching, sequential spine otherwise
  const spineEdges: SpineFlowEdge[] = [];
  for (let i = 1; i < steps.length; i++) {
    const parentIdx = hasBranching ? Math.max(0, parentIndexByStep[i]) : i - 1;
    const prevRenderId = stepRenderIds[parentIdx];
    const currRenderId = stepRenderIds[i];
    const prevStep = steps[parentIdx];
    const currStep = steps[i];
    const currNode = primaryByRenderId.get(currRenderId);

    const matchingGraphEdge: GraphEdge | undefined = walkthrough.subgraphEdges.find(
      (e) =>
        (e.from === prevStep.nodeId && e.to === currStep.nodeId) ||
        (e.from === currStep.nodeId && e.to === prevStep.nodeId)
    );

    const edgeKind: FlowEdgeKind =
      currStep.edgeKind ??
      (hasBranching && parentIdx !== i - 1 ? 'branch' : 'sequential');

    const persianLabel = translateEdgeLabelToPersian(
      currStep.edgeLabel || matchingGraphEdge?.label,
      currNode?.layerKind ?? 'logic',
      edgeKind
    );

    spineEdges.push({
      id: `edge-${i}-${prevRenderId}-${currRenderId}`,
      fromRenderId: prevRenderId,
      toRenderId: currRenderId,
      toStepIndex: i,
      label: persianLabel,
      edgeKind,
      isBranchExtra: hasBranching && parentIdx !== i - 1,
    });
  }

  // Ranked, collision-free context nodes on nearest outer tracks (never crossing crowded middle rows)
  const contextNodes: PositionedFlowNode[] = [];
  const contextEdges: ContextFlowEdge[] = [];

  if (showContextNodes && totalSteps > 0) {
    const stepOriginalIds = new Set(steps.map((s) => s.nodeId));
    const scoredCandidates: Array<{
      node: GraphNode;
      anchor: PositionedFlowNode;
      edgeLabel: string;
      edgeDirection: 'incoming' | 'outgoing';
      score: number;
      useTopTrack: boolean;
    }> = [];

    for (const gNode of walkthrough.subgraphNodes) {
      if (stepOriginalIds.has(gNode.id)) continue;

      const linkedEdges = walkthrough.subgraphEdges.filter(
        (e) =>
          e.label !== 'contains' &&
          ((e.from === gNode.id && firstStepRenderByOriginalId.has(e.to)) ||
            (e.to === gNode.id && firstStepRenderByOriginalId.has(e.from)))
      );
      if (linkedEdges.length === 0) continue;

      const primaryEdge = [...linkedEdges].sort((a, b) => {
        const scoreE = (lbl: string) => (lbl === 'calls' ? 0 : lbl.startsWith('import') ? 1 : 2);
        return scoreE(a.label) - scoreE(b.label);
      })[0];

      const isIncoming =
        firstStepRenderByOriginalId.has(primaryEdge.to) && primaryEdge.from === gNode.id;
      const anchorOrigId = isIncoming ? primaryEdge.to : primaryEdge.from;
      const anchorRenderId = firstStepRenderByOriginalId.get(anchorOrigId);
      const anchor = anchorRenderId ? primaryByRenderId.get(anchorRenderId) : undefined;
      if (!anchor) continue;

      // Skip middle-row attachments when diagram has >=3 rows so context curves never slice across cards
      if (totalRows >= 3 && anchor.row > 0 && anchor.row < totalRows - 1) continue;

      const callBonus = linkedEdges.some((e) => e.label === 'calls') ? 12 : 0;
      const score = linkedEdges.length * 10 + callBonus + Math.min(20, gNode.degree ?? 1);
      const useTopTrack = totalRows === 1 ? scoredCandidates.length % 2 === 0 : anchor.row === 0;
      const ctxLayer = inferStepLayerKind(
        { filePath: gNode.source_file, symbolName: gNode.label },
        gNode
      );

      scoredCandidates.push({
        node: gNode,
        anchor,
        edgeLabel: translateEdgeLabelToPersian(primaryEdge.label, ctxLayer, 'sequential'),
        edgeDirection: isIncoming ? 'incoming' : 'outgoing',
        score,
        useTopTrack,
      });
    }

    scoredCandidates.sort((a, b) => b.score - a.score);
    const chosen = scoredCandidates.slice(0, 6);

    const topTrackXs: number[] = [];
    const bottomTrackXs: number[] = [];
    const topY = -CONTEXT_TRACK_OFFSET_Y;
    const bottomY = (totalRows - 1) * ROW_GAP + CONTEXT_TRACK_OFFSET_Y;

    chosen.forEach((cand, cIdx) => {
      const useTopTrack = totalRows === 1 ? cIdx % 2 === 0 : cand.useTopTrack;
      const trackXs = useTopTrack ? topTrackXs : bottomTrackXs;
      const placedX = findFreeTrackX(cand.anchor.x, trackXs, CONTEXT_MIN_DX);
      const placedY = useTopTrack ? topY : bottomY;
      const renderId = `ctx-${cand.node.id}`;
      const ctxLayer = inferStepLayerKind(
        { filePath: cand.node.source_file, symbolName: cand.node.label },
        cand.node
      );
      const stepNum = (cand.anchor.stepIndex ?? 0) + 1;

      contextNodes.push({
        renderId,
        originalNodeId: cand.node.id,
        title: cand.node.label,
        label: cand.node.label,
        sourceFile: cand.node.source_file,
        layerKind: ctxLayer,
        x: placedX,
        y: placedY,
        width: CONTEXT_NODE_W,
        height: CONTEXT_NODE_H,
        stepIndex: null,
        phase: null,
        row: useTopTrack ? -1 : totalRows,
        col: cand.anchor.col,
        isContext: true,
        linkedStepIndex: cand.anchor.stepIndex ?? 0,
        contextReason:
          cand.edgeDirection === 'incoming'
            ? `پیش‌نیاز یا فراخواننده گام ${stepNum} (${cand.edgeLabel})`
            : `وابستگی کمکی مورد استفاده در گام ${stepNum} (${cand.edgeLabel})`,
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
      width: 820,
      height: 460,
      colsPerRow,
      totalRows,
      hasBranching,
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
  const width = Math.max(820, rawWidth);
  const height = Math.max(460, rawHeight);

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
    hasBranching,
  };
}

export interface ConnectorPathGeometry {
  d: string;
  labelX: number;
  labelY: number;
}

/**
 * Estimates crisp pill width for Persian or English edge labels so labels are NEVER chopped at 10 chars.
 */
export function estimateEdgeLabelWidth(label: string): number {
  const len = Math.max(4, label.length);
  return Math.max(66, Math.min(188, Math.round(len * 6.4 + 20)));
}

/**
 * Generates crisp border-to-border SVG paths between cards without overlapping card bodies
 * or placing vertical turn labels straight over stroke lines.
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
      labelY: Math.round(a.y - 20),
    };
  }

  // Same column vertical turn between Row N and Row N+1
  if (Math.abs(dx) < 12) {
    const dirY = dy >= 0 ? 1 : -1;
    const startY = a.y + dirY * (a.height / 2 + 2);
    const endY = b.y - dirY * (b.height / 2 + 4);
    return {
      d: `M ${a.x} ${startY} L ${b.x} ${endY}`,
      // Offset label cleanly away from vertical stroke centerline
      labelX: Math.round(a.x),
      labelY: Math.round((startY + endY) / 2),
    };
  }

  // Clean vertical-exit S-curve (branching DAG links and outer-track context connectors)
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

/**
 * Computes a clean Fit-to-Screen zoom & pan transform inside the SVG viewport coordinates.
 */
export function computeFitTransform(
  layoutWidth: number,
  layoutHeight: number,
  paddingScale = 0.94
): { zoom: number; pan: { x: number; y: number } } {
  const safeScale = Math.max(0.75, Math.min(1, paddingScale));
  const zoom = Number(safeScale.toFixed(2));
  return {
    zoom,
    pan: {
      x: Math.round(((1 - zoom) * layoutWidth) / 2),
      y: Math.round(((1 - zoom) * layoutHeight) / 2),
    },
  };
}

/**
 * Computes pan offsets that smoothly center the active walkthrough node inside the SVG viewBox.
 */
export function computeFocusPanForNode(
  node: PositionedFlowNode,
  layoutWidth: number,
  layoutHeight: number,
  zoom: number
): { x: number; y: number } {
  return {
    x: Math.round(layoutWidth / 2 - node.x * zoom),
    y: Math.round(layoutHeight / 2 - node.y * zoom),
  };
}
