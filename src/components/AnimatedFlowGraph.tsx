import React, { useMemo, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Maximize2, ArrowRight } from 'lucide-react';
import type { FeatureWalkthrough, GraphNode, WalkthroughPhase } from '../types/graphify';

interface AnimatedFlowGraphProps {
  walkthrough: FeatureWalkthrough;
  activeStepIndex: number;
  isPlaying: boolean;
  isDark: boolean;
  onSelectStep: (stepIndex: number) => void;
}

interface PositionedNode {
  id: string;
  label: string;
  sourceFile?: string;
  x: number;
  y: number;
  stepIndex: number | null;
  phase: WalkthroughPhase | null;
  isContext: boolean;
}

const PHASE_LABEL: Record<WalkthroughPhase, string> = {
  entry: 'ورود درخواست',
  execution: 'اجرای کد',
  completion: 'پایان و خروجی',
};

export const AnimatedFlowGraph: React.FC<AnimatedFlowGraphProps> = ({
  walkthrough,
  activeStepIndex,
  isPlaying,
  isDark,
  onSelectStep,
}) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const dragStateRef = useRef<{ dragging: boolean; startX: number; startY: number; origX: number; origY: number }>({
    dragging: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const { nodes, edges, spineEdges, width, height } = useMemo(() => {
    const steps = walkthrough.steps;
    const nodeById = new Map<string, GraphNode>(
      walkthrough.subgraphNodes.map((n) => [n.id, n])
    );

    const positioned = new Map<string, PositionedNode>();
    const totalSteps = Math.max(steps.length, 1);

    const canvasW = Math.max(880, totalSteps * 210 + 120);
    const canvasH = 520;
    const centerY = canvasH / 2;

    // Position primary walkthrough steps cleanly from left to right with gentle vertical wave
    steps.forEach((step, idx) => {
      const existing = positioned.get(step.nodeId);
      if (existing) return;

      const x = 130 + idx * 200;
      const yOffset = idx % 2 === 0 ? -24 : 36;
      const gNode = nodeById.get(step.nodeId);

      positioned.set(step.nodeId, {
        id: step.nodeId,
        label: step.symbolName || gNode?.label || step.title,
        sourceFile: step.filePath || gNode?.source_file,
        x,
        y: centerY + yOffset,
        stepIndex: idx,
        phase: step.phase,
        isContext: false,
      });
    });

    // Place up to 16 context nodes around their connected spine anchors
    const contextCandidates = walkthrough.subgraphNodes
      .filter((n) => !positioned.has(n.id))
      .slice(0, 16);

    contextCandidates.forEach((cNode, idx) => {
      const linkedEdge = walkthrough.subgraphEdges.find(
        (e) =>
          (e.from === cNode.id && positioned.has(e.to)) ||
          (e.to === cNode.id && positioned.has(e.from))
      );

      let anchorX = 180 + ((idx * 170) % (canvasW - 260));
      let anchorY = centerY;

      if (linkedEdge) {
        const anchorId = positioned.has(linkedEdge.from) ? linkedEdge.from : linkedEdge.to;
        const anchor = positioned.get(anchorId);
        if (anchor) {
          anchorX = anchor.x;
          anchorY = anchor.y;
        }
      }

      const topSide = idx % 2 === 0;
      const spreadX = ((idx % 3) - 1) * 95;
      const y = topSide ? Math.max(68, anchorY - 148 - (idx % 2) * 28) : Math.min(canvasH - 68, anchorY + 148 + (idx % 2) * 28);
      const x = Math.max(95, Math.min(canvasW - 95, anchorX + spreadX));

      positioned.set(cNode.id, {
        id: cNode.id,
        label: cNode.label,
        sourceFile: cNode.source_file,
        x,
        y,
        stepIndex: null,
        phase: null,
        isContext: true,
      });
    });

    // Build explicit consecutive spine edges for the walkthrough animation
    const spine: Array<{
      id: string;
      fromId: string;
      toId: string;
      toStepIndex: number;
      label: string;
    }> = [];

    for (let i = 1; i < steps.length; i++) {
      const prevStep = steps[i - 1];
      const currStep = steps[i];
      const fromId = currStep.fromNodeId && positioned.has(currStep.fromNodeId)
        ? currStep.fromNodeId
        : prevStep.nodeId;
      const toId = currStep.nodeId;
      if (fromId === toId) continue;

      const matchingGraphEdge = walkthrough.subgraphEdges.find(
        (e) =>
          (e.from === fromId && e.to === toId) ||
          (e.from === toId && e.to === fromId)
      );

      spine.push({
        id: `spine-${i}-${fromId}-${toId}`,
        fromId,
        toId,
        toStepIndex: i,
        label: currStep.edgeLabel || matchingGraphEdge?.label || 'calls',
      });
    }

    const contextEdges = walkthrough.subgraphEdges.filter(
      (e) =>
        positioned.has(e.from) &&
        positioned.has(e.to) &&
        !spine.some(
          (s) =>
            (s.fromId === e.from && s.toId === e.to) ||
            (s.fromId === e.to && s.toId === e.from)
        )
    );

    return {
      nodes: Array.from(positioned.values()),
      edges: contextEdges.slice(0, 32),
      spineEdges: spine,
      width: canvasW,
      height: canvasH,
    };
  }, [walkthrough]);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const activeStep = walkthrough.steps[activeStepIndex];
  const hoveredNode = hoveredNodeId ? nodeMap.get(hoveredNodeId) : null;

  const makeCurvePath = (a: PositionedNode, b: PositionedNode) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const ctrlOffset = Math.max(40, Math.abs(dx) * 0.42);
    const c1x = a.x + (dx >= 0 ? ctrlOffset : -ctrlOffset);
    const c1y = a.y + dy * 0.12;
    const c2x = b.x - (dx >= 0 ? ctrlOffset : -ctrlOffset);
    const c2y = b.y - dy * 0.12;
    return `M ${a.x} ${a.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${b.x} ${b.y}`;
  };

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if ((e.target as HTMLElement).closest('[data-node-interactive="true"]')) return;
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!dragStateRef.current.dragging) return;
    setPan({
      x: dragStateRef.current.origX + (e.clientX - dragStateRef.current.startX),
      y: dragStateRef.current.origY + (e.clientY - dragStateRef.current.startY),
    });
  };

  const handleMouseUp = () => {
    dragStateRef.current.dragging = false;
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden h-full min-h-[460px]">
      {/* Canvas Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/60">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-semibold text-slate-800 dark:text-slate-100">نقشه متحرک جریان درخواست</span>
          <span className="text-slate-400 dark:text-slate-500" aria-hidden="true">·</span>
          <span className="text-slate-600 dark:text-slate-400 tabular-nums">
            {walkthrough.steps.length} گام مسیر اصلی
          </span>
        </div>

        {/* Legend with explicit dual-coded labels */}
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600 dark:text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 border border-amber-600 dark:border-amber-400" />
            <span>ورود</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-sky-600 dark:bg-sky-400 border border-sky-700 dark:border-sky-300" />
            <span>در حال اجرا</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-400 border border-emerald-700 dark:border-emerald-300" />
            <span>تکمیل‌شده</span>
          </span>

          <div className="flex items-center gap-1 border-r border-slate-200 dark:border-slate-700 pr-3 mr-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
              title="بزرگ‌نمایی"
              aria-label="بزرگ‌نمایی"
              className="p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
              title="کوچک‌نمایی"
              aria-label="کوچک‌نمایی"
              className="p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              title="بازنشانی نما"
              aria-label="بازنشانی نما"
              className="p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Interactive SVG Canvas */}
      <div dir="ltr" className="relative flex-1 bg-slate-50/40 dark:bg-slate-950 overflow-hidden select-none">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          className="w-full h-full cursor-grab active:cursor-grabbing"
        >
          <defs>
            <pattern id="graph-grid" width="28" height="28" patternUnits="userSpaceOnUse">
              <path
                d="M 28 0 L 0 0 0 28"
                fill="none"
                stroke={isDark ? '#1e293b' : '#e2e8f0'}
                strokeWidth="0.7"
                opacity={isDark ? '0.85' : '0.65'}
              />
            </pattern>

            <marker
              id="arrow-muted"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#475569' : '#cbd5e1'} />
            </marker>

            <marker
              id="arrow-active"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#38bdf8' : '#0284c7'} />
            </marker>

            <marker
              id="arrow-visited"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#34d399' : '#059669'} />
            </marker>
          </defs>

          <rect width={width} height={height} fill="url(#graph-grid)" />

          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* Subtle background context edges */}
            {edges.map((edge, idx) => {
              const a = nodeMap.get(edge.from);
              const b = nodeMap.get(edge.to);
              if (!a || !b) return null;
              const isRelatedToActive =
                activeStep && (edge.from === activeStep.nodeId || edge.to === activeStep.nodeId);

              return (
                <path
                  key={`ctx-${idx}-${edge.from}-${edge.to}`}
                  d={makeCurvePath(a, b)}
                  fill="none"
                  stroke={
                    isRelatedToActive
                      ? isDark ? '#64748b' : '#94a3b8'
                      : isDark ? '#1e293b' : '#e2e8f0'
                  }
                  strokeWidth={isRelatedToActive ? 1.5 : 1}
                  strokeDasharray="3 3"
                  markerEnd="url(#arrow-muted)"
                />
              );
            })}

            {/* Walkthrough spine edges + animated request packet */}
            {spineEdges.map((edge) => {
              const a = nodeMap.get(edge.fromId);
              const b = nodeMap.get(edge.toId);
              if (!a || !b) return null;

              const isCurrentEdge = edge.toStepIndex === activeStepIndex;
              const isVisitedEdge = edge.toStepIndex < activeStepIndex;
              const pathD = makeCurvePath(a, b);
              const midX = (a.x + b.x) / 2;
              const midY = (a.y + b.y) / 2 - 12;

              return (
                <g key={edge.id}>
                  <path
                    d={pathD}
                    fill="none"
                    stroke={
                      isCurrentEdge
                        ? isDark ? '#38bdf8' : '#0284c7'
                        : isVisitedEdge
                          ? isDark ? '#10b981' : '#059669'
                          : isDark ? '#334155' : '#cbd5e1'
                    }
                    strokeWidth={isCurrentEdge ? 3 : isVisitedEdge ? 2.2 : 1.75}
                    className={isCurrentEdge ? 'animate-flow-dash' : undefined}
                    markerEnd={
                      isCurrentEdge
                        ? 'url(#arrow-active)'
                        : isVisitedEdge
                          ? 'url(#arrow-visited)'
                          : 'url(#arrow-muted)'
                    }
                  />

                  {/* Edge label */}
                  <rect
                    x={midX - 28}
                    y={midY - 9}
                    width={56}
                    height={16}
                    rx={4}
                    fill={isDark ? '#0f172a' : '#ffffff'}
                    stroke={
                      isCurrentEdge
                        ? isDark ? '#0369a1' : '#bae6fd'
                        : isDark ? '#334155' : '#e2e8f0'
                    }
                    strokeWidth={1}
                  />
                  <text
                    x={midX}
                    y={midY + 2}
                    textAnchor="middle"
                    className="font-mono text-[9px]"
                    fill={
                      isCurrentEdge
                        ? isDark ? '#7dd3fc' : '#0369a1'
                        : isDark ? '#94a3b8' : '#64748b'
                    }
                  >
                    {edge.label.slice(0, 10)}
                  </text>

                  {/* Animated moving signal pulse traveling along active step edge */}
                  {isCurrentEdge && (
                    <g>
                      <circle r="6" fill={isDark ? '#38bdf8' : '#0284c7'} opacity="0.28">
                        <animateMotion
                          dur={isPlaying ? '1.15s' : '1.75s'}
                          repeatCount="indefinite"
                          path={pathD}
                        />
                      </circle>
                      <circle
                        r="3.6"
                        fill={isDark ? '#7dd3fc' : '#0ea5e9'}
                        stroke={isDark ? '#0f172a' : '#ffffff'}
                        strokeWidth="1.2"
                      >
                        <animateMotion
                          dur={isPlaying ? '1.15s' : '1.75s'}
                          repeatCount="indefinite"
                          path={pathD}
                        />
                      </circle>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Context nodes */}
            {nodes
              .filter((n) => n.isContext)
              .map((node) => {
                const isHovered = hoveredNodeId === node.id;
                const shortLabel =
                  node.label.length > 20 ? `${node.label.slice(0, 18)}…` : node.label;
                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    onMouseEnter={() => setHoveredNodeId(node.id)}
                    onMouseLeave={() => setHoveredNodeId(null)}
                    className="cursor-default"
                  >
                    <rect
                      x={-68}
                      y={-18}
                      width={136}
                      height={36}
                      rx={8}
                      fill={isDark ? '#0f172a' : '#ffffff'}
                      stroke={
                        isHovered
                          ? isDark ? '#94a3b8' : '#64748b'
                          : isDark ? '#334155' : '#cbd5e1'
                      }
                      strokeWidth={1}
                      opacity={isHovered ? 1 : 0.78}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      className="font-mono text-[10px]"
                      fill={
                        isHovered
                          ? isDark ? '#f1f5f9' : '#0f172a'
                          : isDark ? '#94a3b8' : '#64748b'
                      }
                    >
                      {shortLabel}
                    </text>
                  </g>
                );
              })}

            {/* Primary Walkthrough Spine Nodes */}
            {nodes
              .filter((n) => !n.isContext)
              .map((node) => {
                const sIdx = node.stepIndex ?? 0;
                const isActive = sIdx === activeStepIndex;
                const isVisited = sIdx < activeStepIndex;
                const isEntry = node.phase === 'entry';
                const isCompletion = node.phase === 'completion';

                let fill = isDark ? '#1e293b' : '#ffffff';
                let stroke = isDark ? '#334155' : '#cbd5e1';
                let titleColor = isDark ? '#f1f5f9' : '#0f172a';
                let badgeBg = isDark ? '#334155' : '#f1f5f9';
                let badgeText = isDark ? '#cbd5e1' : '#475569';
                let phaseColor = isDark ? '#94a3b8' : '#64748b';
                const fileColor = isDark ? '#94a3b8' : '#64748b';

                if (isActive) {
                  fill = isDark ? '#082f49' : '#f0f9ff';
                  stroke = isDark ? '#38bdf8' : '#0284c7';
                  titleColor = isDark ? '#e0f2fe' : '#0c4a6e';
                  badgeBg = isDark ? '#0ea5e9' : '#0284c7';
                  badgeText = isDark ? '#082f49' : '#ffffff';
                  phaseColor = isDark ? '#7dd3fc' : '#0369a1';
                } else if (isVisited || (isCompletion && activeStepIndex === walkthrough.steps.length - 1)) {
                  fill = isDark ? '#022c22' : '#ecfdf5';
                  stroke = isDark ? '#10b981' : '#059669';
                  titleColor = isDark ? '#d1fae5' : '#064e3b';
                  badgeBg = isDark ? '#10b981' : '#059669';
                  badgeText = isDark ? '#022c22' : '#ffffff';
                  phaseColor = isDark ? '#6ee7b7' : '#047857';
                } else if (isEntry) {
                  fill = isDark ? '#451a03' : '#fffbeb';
                  stroke = isDark ? '#f59e0b' : '#d97706';
                  titleColor = isDark ? '#fef3c7' : '#78350f';
                  badgeBg = isDark ? '#78350f' : '#fef3c7';
                  badgeText = isDark ? '#fde68a' : '#92400e';
                  phaseColor = isDark ? '#fcd34d' : '#b45309';
                }

                const shortLabel =
                  node.label.length > 21 ? `${node.label.slice(0, 19)}…` : node.label;
                const shortFile = node.sourceFile
                  ? node.sourceFile.split('/').slice(-2).join('/')
                  : '';

                return (
                  <g
                    key={node.id}
                    data-node-interactive="true"
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => onSelectStep(sIdx)}
                    onMouseEnter={() => setHoveredNodeId(node.id)}
                    onMouseLeave={() => setHoveredNodeId(null)}
                    className="cursor-pointer"
                  >
                    {isActive && (
                      <rect
                        x={-88}
                        y={-36}
                        width={176}
                        height={72}
                        rx={14}
                        fill="none"
                        stroke={isDark ? '#38bdf8' : '#0ea5e9'}
                        strokeWidth={2}
                        className="animate-signal-ring"
                      />
                    )}

                    <rect
                      x={-84}
                      y={-32}
                      width={168}
                      height={64}
                      rx={10}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={isActive ? 2.5 : 1.5}
                    />

                    {/* Step index badge */}
                    <rect
                      x={-76}
                      y={-24}
                      width={26}
                      height={18}
                      rx={5}
                      fill={badgeBg}
                    />
                    <text
                      x={-63}
                      y={-12}
                      textAnchor="middle"
                      className="font-mono text-[10px] font-semibold"
                      fill={badgeText}
                    >
                      {sIdx + 1}
                    </text>

                    {/* Phase text */}
                    <text
                      x={74}
                      y={-12}
                      textAnchor="end"
                      className="text-[10px] font-medium"
                      fill={phaseColor}
                    >
                      {node.phase ? PHASE_LABEL[node.phase] : ''}
                    </text>

                    {/* Symbol name */}
                    <text
                      x={0}
                      y={8}
                      textAnchor="middle"
                      className="font-mono text-[12px] font-semibold"
                      fill={titleColor}
                    >
                      {shortLabel}
                    </text>

                    {/* File path hint */}
                    {shortFile && (
                      <text
                        x={0}
                        y={24}
                        textAnchor="middle"
                        className="font-mono text-[9px]"
                        fill={fileColor}
                      >
                        {shortFile.length > 26 ? `…${shortFile.slice(-24)}` : shortFile}
                      </text>
                    )}
                  </g>
                );
              })}
          </g>
        </svg>

        {/* Floating info footer inside graph viewport when hovering a node */}
        {hoveredNode && (
          <div dir="rtl" className="absolute bottom-3 right-3 left-3 md:left-auto md:max-w-md bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border border-slate-200 dark:border-slate-700 rounded-lg px-3.5 py-2.5 text-xs shadow-xs pointer-events-none flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div dir="ltr" className="font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                {hoveredNode.label}
              </div>
              {hoveredNode.sourceFile && (
                <div dir="ltr" className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {hoveredNode.sourceFile}
                </div>
              )}
            </div>
            {hoveredNode.stepIndex !== null && (
              <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 font-medium shrink-0">
                <span>گام {hoveredNode.stepIndex + 1}</span>
                <ArrowRight className="w-3 h-3" />
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
