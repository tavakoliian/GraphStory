import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  ArrowLeft,
  Layers,
  Monitor,
  Server,
  ShieldCheck,
  Cpu,
  Database,
  Zap,
  Globe,
} from 'lucide-react';
import type {
  FeatureWalkthrough,
  FlowEdgeKind,
  FlowLayerKind,
  WalkthroughPhase,
} from '../types/graphify';
import {
  computeFitTransform,
  computeFocusPanForNode,
  computeWalkthroughFlowLayout,
  estimateEdgeLabelWidth,
  getFlowLayerLabel,
  makeStepConnectorPath,
  type PositionedFlowNode,
} from '../utils/flowGraphLayout';

interface AnimatedFlowGraphProps {
  walkthrough: FeatureWalkthrough;
  activeStepIndex: number;
  isPlaying: boolean;
  isDark: boolean;
  onSelectStep: (stepIndex: number) => void;
}

const PHASE_LABEL: Record<WalkthroughPhase, string> = {
  entry: 'ورود',
  execution: 'اجرا',
  completion: 'پایان',
};

const EDGE_KIND_LABEL: Record<Exclude<FlowEdgeKind, 'sequential'>, string> = {
  branch: 'انشعاب شرطی',
  error: 'مسیر خطا',
  parallel: 'موازی',
  return: 'بازگشت',
};

function LayerIcon({ layer, className }: { layer: FlowLayerKind; className?: string }) {
  switch (layer) {
    case 'ui':
      return <Monitor className={className} />;
    case 'api':
      return <Server className={className} />;
    case 'validation':
      return <ShieldCheck className={className} />;
    case 'db':
      return <Database className={className} />;
    case 'cache':
      return <Zap className={className} />;
    case 'external':
      return <Globe className={className} />;
    default:
      return <Cpu className={className} />;
  }
}

function getLayerAccentClasses(layer: FlowLayerKind, isActive: boolean, isVisited: boolean): string {
  if (isActive) return 'text-sky-700 dark:text-sky-300';
  if (isVisited) return 'text-emerald-700 dark:text-emerald-300';
  switch (layer) {
    case 'ui':
      return 'text-indigo-700 dark:text-indigo-300';
    case 'api':
      return 'text-sky-700 dark:text-sky-300';
    case 'validation':
      return 'text-amber-700 dark:text-amber-300';
    case 'db':
      return 'text-emerald-700 dark:text-emerald-300';
    case 'cache':
      return 'text-violet-700 dark:text-violet-300';
    case 'external':
      return 'text-rose-700 dark:text-rose-300';
    default:
      return 'text-slate-600 dark:text-slate-300';
  }
}

function getEdgeStrokeColors(
  kind: FlowEdgeKind,
  isCurrent: boolean,
  isVisited: boolean,
  isDark: boolean
): {
  stroke: string;
  marker: string;
  dasharray?: string;
  labelBg: string;
  labelBorder: string;
  labelText: string;
} {
  if (kind === 'error') {
    return {
      stroke: isCurrent ? (isDark ? '#fb7185' : '#e11d48') : isDark ? '#e11d48' : '#f43f5e',
      marker: 'url(#arrow-error)',
      dasharray: '5 4',
      labelBg: isDark ? '#4c0519' : '#fff1f2',
      labelBorder: isDark ? '#be123c' : '#fecdd3',
      labelText: isDark ? '#fda4af' : '#be123c',
    };
  }

  if (isCurrent) {
    return {
      stroke: isDark ? '#38bdf8' : '#0284c7',
      marker: 'url(#arrow-active)',
      labelBg: isDark ? '#082f49' : '#f0f9ff',
      labelBorder: isDark ? '#0369a1' : '#bae6fd',
      labelText: isDark ? '#7dd3fc' : '#0369a1',
    };
  }

  if (isVisited) {
    return {
      stroke: isDark ? '#10b981' : '#059669',
      marker: 'url(#arrow-visited)',
      dasharray: kind === 'return' ? '3 4' : kind === 'branch' ? '6 4' : undefined,
      labelBg: isDark ? '#022c22' : '#ecfdf5',
      labelBorder: isDark ? '#047857' : '#a7f3d0',
      labelText: isDark ? '#6ee7b7' : '#047857',
    };
  }

  if (kind === 'branch') {
    return {
      stroke: isDark ? '#f59e0b' : '#d97706',
      marker: 'url(#arrow-branch)',
      dasharray: '6 4',
      labelBg: isDark ? '#451a03' : '#fffbeb',
      labelBorder: isDark ? '#b45309' : '#fde68a',
      labelText: isDark ? '#fcd34d' : '#92400e',
    };
  }

  if (kind === 'parallel') {
    return {
      stroke: isDark ? '#a78bfa' : '#7c3aed',
      marker: 'url(#arrow-parallel)',
      dasharray: '7 3',
      labelBg: isDark ? '#2e1065' : '#f5f3ff',
      labelBorder: isDark ? '#6d28d9' : '#ddd6fe',
      labelText: isDark ? '#c4b5fd' : '#5b21b6',
    };
  }

  if (kind === 'return') {
    return {
      stroke: isDark ? '#34d399' : '#059669',
      marker: 'url(#arrow-return)',
      dasharray: '2 4',
      labelBg: isDark ? '#022c22' : '#ecfdf5',
      labelBorder: isDark ? '#047857' : '#a7f3d0',
      labelText: isDark ? '#6ee7b7' : '#047857',
    };
  }

  return {
    stroke: isDark ? '#475569' : '#cbd5e1',
    marker: 'url(#arrow-muted)',
    labelBg: isDark ? '#0f172a' : '#ffffff',
    labelBorder: isDark ? '#334155' : '#e2e8f0',
    labelText: isDark ? '#cbd5e1' : '#475569',
  };
}

export const AnimatedFlowGraph: React.FC<AnimatedFlowGraphProps> = ({
  walkthrough,
  activeStepIndex,
  isPlaying,
  isDark,
  onSelectStep,
}) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [showContext, setShowContext] = useState(true);
  const [hoveredRenderId, setHoveredRenderId] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({
    dragging: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const layout = useMemo(
    () => computeWalkthroughFlowLayout(walkthrough, { showContextNodes: showContext }),
    [walkthrough, showContext]
  );

  const nodeMap = useMemo(
    () => new Map<string, PositionedFlowNode>(layout.nodes.map((n) => [n.renderId, n])),
    [layout.nodes]
  );

  const activeStepRenderId = `step-${activeStepIndex}`;
  const activeNode = nodeMap.get(activeStepRenderId) ?? null;
  const hoveredNode = hoveredRenderId ? nodeMap.get(hoveredRenderId) : null;
  const footerNode = hoveredNode ?? activeNode;

  const hasContextCandidates = useMemo(() => {
    const usedIds = new Set(walkthrough.steps.map((s) => s.nodeId));
    return walkthrough.subgraphNodes.some((n) => !usedIds.has(n.id));
  }, [walkthrough]);

  const nonSequentialKinds = useMemo(() => {
    const kinds = new Set<Exclude<FlowEdgeKind, 'sequential'>>();
    for (const edge of layout.spineEdges) {
      if (edge.edgeKind !== 'sequential') {
        kinds.add(edge.edgeKind);
      }
    }
    return Array.from(kinds);
  }, [layout.spineEdges]);

  // Precompute spine edge geometries with simple vertical nudge to prevent pill collisions
  const spineEdgeViews = useMemo(() => {
    const placedLabels: Array<{ x: number; y: number; w: number }> = [];
    return layout.spineEdges.map((edge) => {
      const a = nodeMap.get(edge.fromRenderId);
      const b = nodeMap.get(edge.toRenderId);
      if (!a || !b) return null;
      const geom = makeStepConnectorPath(a, b);
      const pillW = estimateEdgeLabelWidth(edge.label);
      let labelX = geom.labelX;
      let labelY = geom.labelY;

      for (let attempt = 0; attempt < 3; attempt++) {
        const collides = placedLabels.some(
          (p) => Math.abs(p.y - labelY) < 22 && Math.abs(p.x - labelX) < (p.w + pillW) / 2 + 6
        );
        if (!collides) break;
        labelY += attempt % 2 === 0 ? -24 : 48;
      }
      // Keep label cleanly inside SVG viewBox bounds
      labelX = Math.max(pillW / 2 + 8, Math.min(layout.width - pillW / 2 - 8, labelX));
      labelY = Math.max(16, Math.min(layout.height - 16, labelY));
      placedLabels.push({ x: labelX, y: labelY, w: pillW });

      return { edge, geom, pillW, labelX, labelY };
    });
  }, [layout.spineEdges, layout.width, layout.height, nodeMap]);

  // Precompute context edge geometries with collision-aware staggering so sibling labels never pile up
  const contextEdgeViews = useMemo(() => {
    const placedLabels: Array<{ x: number; y: number; w: number }> = spineEdgeViews
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .map((item) => ({ x: item.labelX, y: item.labelY, w: item.pillW }));

    return layout.contextEdges.map((edge) => {
      const a = nodeMap.get(edge.fromRenderId);
      const b = nodeMap.get(edge.toRenderId);
      if (!a || !b) return null;

      const geom = makeStepConnectorPath(a, b);
      const pillW = estimateEdgeLabelWidth(edge.label);
      const ctxNode = a.isContext ? a : b;
      const primaryNode = a.isContext ? b : a;
      const dirY = ctxNode.y < primaryNode.y ? -1 : 1;

      // Anchor label slightly closer to its own satellite card so parallel edges fan out naturally
      let labelX = Math.round(ctxNode.x * 0.72 + primaryNode.x * 0.28);
      const baseGapY = primaryNode.y + dirY * (primaryNode.height / 2 + 44);
      let labelY = Math.round(baseGapY);

      const candidateOffsets = [0, dirY * 26, dirY * -22, dirY * 50];
      for (const offset of candidateOffsets) {
        const testY = Math.round(baseGapY + offset);
        const collidesLabel = placedLabels.some(
          (p) => Math.abs(p.y - testY) < 22 && Math.abs(p.x - labelX) < (p.w + pillW) / 2 + 10
        );
        const hitsCtxCard = Math.abs(testY - ctxNode.y) < ctxNode.height / 2 + 14;
        const hitsPrimaryCard = Math.abs(testY - primaryNode.y) < primaryNode.height / 2 + 14;
        if (!collidesLabel && !hitsCtxCard && !hitsPrimaryCard) {
          labelY = testY;
          break;
        }
      }

      labelX = Math.max(pillW / 2 + 8, Math.min(layout.width - pillW / 2 - 8, labelX));
      labelY = Math.max(16, Math.min(layout.height - 16, labelY));

      const isRelatedToHovered =
        hoveredRenderId === edge.fromRenderId || hoveredRenderId === edge.toRenderId;
      const isRelatedToActive = edge.anchorStepIndex === activeStepIndex;
      const emphasize = isRelatedToHovered || isRelatedToActive;
      if (emphasize) {
        placedLabels.push({ x: labelX, y: labelY, w: pillW });
      }

      return { edge, geom, pillW, labelX, labelY, isRelatedToHovered, isRelatedToActive, emphasize };
    });
  }, [layout.contextEdges, layout.width, layout.height, nodeMap, spineEdgeViews, hoveredRenderId, activeStepIndex]);

  const fitToScreen = () => {
    const next = computeFitTransform(layout.width, layout.height, 0.94);
    setZoom(next.zoom);
    setPan(next.pan);
  };

  // Reset pan & zoom cleanly when switching between features
  useEffect(() => {
    const next = computeFitTransform(layout.width, layout.height, 0.96);
    setZoom(next.zoom);
    setPan(next.pan);
    setHoveredRenderId(null);
  }, [walkthrough.featureId, layout.width, layout.height]);

  // Smoothly pan active step into view when zoomed in or when it sits near/outside viewBox margins
  useEffect(() => {
    if (dragStateRef.current.dragging || !activeNode) return;
    if (zoom <= 1.02) return;
    const screenX = activeNode.x * zoom + pan.x;
    const screenY = activeNode.y * zoom + pan.y;
    const outOfSafeZone =
      screenX < layout.width * 0.14 ||
      screenX > layout.width * 0.86 ||
      screenY < layout.height * 0.16 ||
      screenY > layout.height * 0.84;
    if (outOfSafeZone || isPlaying) {
      setPan(computeFocusPanForNode(activeNode, layout.width, layout.height, zoom));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStepIndex, isPlaying]);

  // Non-passive mouse wheel zoom centered smoothly inside SVG canvas
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom((prevZoom) => {
        const nextZoom = Math.max(0.55, Math.min(2.0, Number((prevZoom + delta).toFixed(2))));
        if (nextZoom === prevZoom) return prevZoom;
        const ratio = nextZoom / prevZoom;
        setPan((prevPan) => ({
          x: Math.round(layout.width / 2 - (layout.width / 2 - prevPan.x) * ratio),
          y: Math.round(layout.height / 2 - (layout.height / 2 - prevPan.y) * ratio),
        }));
        return nextZoom;
      });
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [layout.width, layout.height]);

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if ((e.target as HTMLElement).closest('[data-node-interactive="true"]')) return;
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
    setIsDragging(true);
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
    setIsDragging(false);
  };

  const handleKeyActivate = (e: React.KeyboardEvent, stepIdx: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectStep(stepIdx);
    }
  };

  return (
    <div
      data-testid="animated-flow-graph"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden w-full"
    >
      {/* Canvas Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/60">
        <div className="flex flex-wrap items-center gap-2.5 text-sm">
          <span className="font-semibold text-slate-800 dark:text-slate-100">
            نقشه جریان درخواست
          </span>
          <span
            data-testid="flow-layout-mode"
            className={`px-2 py-0.5 rounded-md border text-xs font-medium ${
              layout.hasBranching
                ? 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
            }`}
          >
            {layout.hasBranching ? 'جریان شاخه‌ای (DAG)' : 'جریان ترتیبی (راست به چپ)'}
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {walkthrough.steps.length} گام
          </span>
        </div>

        {/* Legend & Graph Controls */}
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 border border-amber-600 dark:border-amber-400" />
            <span>ورود</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-sky-600 dark:bg-sky-400 border border-sky-700 dark:border-sky-300" />
            <span>فعال</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-400 border border-emerald-700 dark:border-emerald-300" />
            <span>گذشته</span>
          </span>

          {nonSequentialKinds.map((kind) => (
            <span key={kind} className="inline-flex items-center gap-1.5">
              <span
                className={`w-3.5 h-0 border-t-2 ${
                  kind === 'error'
                    ? 'border-dashed border-rose-500'
                    : kind === 'parallel'
                      ? 'border-dashed border-violet-500'
                      : kind === 'return'
                        ? 'border-dotted border-emerald-500'
                        : 'border-dashed border-amber-500'
                }`}
              />
              <span>{EDGE_KIND_LABEL[kind]}</span>
            </span>
          ))}

          {hasContextCandidates && (
            <button
              type="button"
              onClick={() => setShowContext((v) => !v)}
              aria-pressed={showContext}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-medium transition-colors cursor-pointer ${
                showContext
                  ? 'border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>وابستگی‌ها</span>
            </button>
          )}

          <div className="flex items-center gap-1 border-r border-slate-200 dark:border-slate-700 pr-2.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))}
              title="بزرگ‌نمایی"
              aria-label="بزرگ‌نمایی"
              className="p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-xs tabular-nums w-10 text-center text-slate-500 dark:text-slate-400">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.15).toFixed(2))))}
              title="کوچک‌نمایی"
              aria-label="کوچک‌نمایی"
              className="p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={fitToScreen}
              title="جای‌دهی کامل در کادر"
              aria-label="جای‌دهی کامل در کادر"
              className="p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Interactive SVG Canvas */}
      <div
        ref={viewportRef}
        dir="ltr"
        className="relative w-full bg-slate-50/40 dark:bg-slate-950 overflow-hidden select-none max-h-[min(560px,62vh)]"
        style={{ aspectRatio: `${layout.width} / ${layout.height}` }}
      >
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          className="w-full h-full block cursor-grab active:cursor-grabbing"
          aria-label={`دیاگرام جریان ${walkthrough.featureTitle}`}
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

            <marker id="arrow-muted" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#475569' : '#94a3b8'} />
            </marker>
            <marker id="arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#38bdf8' : '#0284c7'} />
            </marker>
            <marker id="arrow-visited" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#34d399' : '#059669'} />
            </marker>
            <marker id="arrow-branch" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#f59e0b' : '#d97706'} />
            </marker>
            <marker id="arrow-error" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#fb7185' : '#e11d48'} />
            </marker>
            <marker id="arrow-parallel" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#a78bfa' : '#7c3aed'} />
            </marker>
            <marker id="arrow-return" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={isDark ? '#34d399' : '#059669'} />
            </marker>
          </defs>

          <rect width={layout.width} height={layout.height} fill="url(#graph-grid)" />

          <g
            transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}
            style={{ transition: isDragging ? 'none' : 'transform 260ms ease-out' }}
          >
            {/* Outer-track context edges (paths first, then non-overlapping labels above) */}
            {contextEdgeViews.map((item) => {
              if (!item) return null;
              const { edge, geom, isRelatedToHovered, isRelatedToActive, emphasize } = item;

              return (
                <path
                  key={edge.id}
                  d={geom.d}
                  fill="none"
                  stroke={
                    isRelatedToHovered
                      ? isDark
                        ? '#38bdf8'
                        : '#0284c7'
                      : isRelatedToActive
                        ? isDark
                          ? '#64748b'
                          : '#94a3b8'
                        : isDark
                          ? '#1e293b'
                          : '#cbd5e1'
                  }
                  strokeWidth={emphasize ? 1.6 : 1}
                  strokeDasharray="4 4"
                  markerEnd={isRelatedToHovered ? 'url(#arrow-active)' : 'url(#arrow-muted)'}
                />
              );
            })}

            {contextEdgeViews.map((item) => {
              if (!item || !item.emphasize) return null;
              const { edge, pillW, labelX, labelY, isRelatedToHovered } = item;

              return (
                <g key={`${edge.id}-label`} pointerEvents="none">
                  <rect
                    x={labelX - pillW / 2}
                    y={labelY - 10}
                    width={pillW}
                    height={20}
                    rx={5}
                    fill={isDark ? '#0f172a' : '#ffffff'}
                    stroke={
                      isRelatedToHovered
                        ? isDark
                          ? '#0369a1'
                          : '#7dd3fc'
                        : isDark
                          ? '#334155'
                          : '#e2e8f0'
                    }
                    strokeWidth={1}
                    opacity={0.98}
                  />
                  <text
                    x={labelX}
                    y={labelY + 3.5}
                    textAnchor="middle"
                    direction="rtl"
                    className="text-[10.5px] font-medium"
                    fill={
                      isRelatedToHovered
                        ? isDark
                          ? '#7dd3fc'
                          : '#0369a1'
                        : isDark
                          ? '#cbd5e1'
                          : '#475569'
                    }
                  >
                    {edge.label}
                  </text>
                </g>
              );
            })}

            {/* Walkthrough spine / DAG edges + full Persian labels + moving pulse */}
            {spineEdgeViews.map((item) => {
              if (!item) return null;
              const { edge, geom, pillW, labelX, labelY } = item;
              const isCurrentEdge = edge.toStepIndex === activeStepIndex;
              const isVisitedEdge = edge.toStepIndex < activeStepIndex;
              const style = getEdgeStrokeColors(edge.edgeKind, isCurrentEdge, isVisitedEdge, isDark);

              return (
                <g key={edge.id}>
                  <path
                    d={geom.d}
                    fill="none"
                    stroke={style.stroke}
                    strokeWidth={isCurrentEdge ? 3 : isVisitedEdge ? 2.2 : 1.85}
                    strokeDasharray={isCurrentEdge ? undefined : style.dasharray}
                    className={isCurrentEdge ? 'animate-flow-dash' : undefined}
                    markerEnd={style.marker}
                  />

                  <g pointerEvents="none">
                    <rect
                      x={labelX - pillW / 2}
                      y={labelY - 11}
                      width={pillW}
                      height={22}
                      rx={6}
                      fill={style.labelBg}
                      stroke={style.labelBorder}
                      strokeWidth={1}
                    />
                    <text
                      x={labelX}
                      y={labelY + 4}
                      textAnchor="middle"
                      direction="rtl"
                      className="text-[11px] font-medium"
                      fill={style.labelText}
                    >
                      {edge.label}
                    </text>
                  </g>

                  {isCurrentEdge && (
                    <g pointerEvents="none">
                      <circle r="6" fill={style.stroke} opacity="0.28">
                        <animateMotion
                          dur={isPlaying ? '1.15s' : '1.75s'}
                          repeatCount="indefinite"
                          path={geom.d}
                        />
                      </circle>
                      <circle
                        r="3.6"
                        fill={edge.edgeKind === 'error' ? '#fda4af' : isDark ? '#7dd3fc' : '#0ea5e9'}
                        stroke={isDark ? '#0f172a' : '#ffffff'}
                        strokeWidth="1.2"
                      >
                        <animateMotion
                          dur={isPlaying ? '1.15s' : '1.75s'}
                          repeatCount="indefinite"
                          path={geom.d}
                        />
                      </circle>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Interactive outer-track Context Nodes (click/Enter jumps to linked step) */}
            {layout.nodes
              .filter((n) => n.isContext)
              .map((node) => {
                const isHovered = hoveredRenderId === node.renderId;
                const linkedStepIdx = node.linkedStepIndex ?? 0;
                const isLinkedToActive = linkedStepIdx === activeStepIndex;
                const shortLabel =
                  node.label.length > 20 ? `${node.label.slice(0, 18)}…` : node.label;
                const halfW = node.width / 2;
                const halfH = node.height / 2;

                return (
                  <g
                    key={node.renderId}
                    data-node-interactive="true"
                    data-testid={`flow-context-${node.originalNodeId}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${node.label} — ${node.contextReason ?? `وابسته به گام ${linkedStepIdx + 1}`}`}
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => onSelectStep(linkedStepIdx)}
                    onKeyDown={(e) => handleKeyActivate(e, linkedStepIdx)}
                    onMouseEnter={() => setHoveredRenderId(node.renderId)}
                    onMouseLeave={() => setHoveredRenderId(null)}
                    onFocus={() => setHoveredRenderId(node.renderId)}
                    onBlur={() => setHoveredRenderId(null)}
                    className="cursor-pointer outline-none"
                  >
                    <rect
                      x={-halfW}
                      y={-halfH}
                      width={node.width}
                      height={node.height}
                      rx={8}
                      fill={isDark ? '#0f172a' : '#ffffff'}
                      stroke={
                        isHovered
                          ? isDark
                            ? '#38bdf8'
                            : '#0284c7'
                          : isLinkedToActive
                            ? isDark
                              ? '#64748b'
                              : '#94a3b8'
                            : isDark
                              ? '#334155'
                              : '#cbd5e1'
                      }
                      strokeWidth={isHovered || isLinkedToActive ? 1.5 : 1}
                      opacity={isHovered || isLinkedToActive ? 1 : 0.88}
                    />
                    <foreignObject
                      x={-halfW + 1}
                      y={-halfH + 1}
                      width={node.width - 2}
                      height={node.height - 2}
                    >
                      <div
                        dir="rtl"
                        className="w-full h-full px-2.5 py-1 flex flex-col justify-center items-center text-center pointer-events-none overflow-hidden"
                      >
                        <div className="flex items-center gap-1 max-w-full">
                          <LayerIcon
                            layer={node.layerKind}
                            className={`w-3 h-3 shrink-0 ${getLayerAccentClasses(node.layerKind, false, false)}`}
                          />
                          <span
                            dir="ltr"
                            className="font-mono text-[11px] font-medium text-slate-700 dark:text-slate-200 truncate"
                          >
                            {shortLabel}
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-full">
                          {getFlowLayerLabel(node.layerKind)} · گام {linkedStepIdx + 1}
                        </span>
                      </div>
                    </foreignObject>
                  </g>
                );
              })}

            {/* Beginner-first Primary Walkthrough Nodes */}
            {layout.nodes
              .filter((n) => !n.isContext)
              .map((node) => {
                const sIdx = node.stepIndex ?? 0;
                const isActive = sIdx === activeStepIndex;
                const isVisited =
                  sIdx < activeStepIndex ||
                  (node.phase === 'completion' && activeStepIndex === walkthrough.steps.length - 1);
                const isEntry = node.phase === 'entry';
                const isCompletion = node.phase === 'completion';

                let fill = isDark ? '#1e293b' : '#ffffff';
                let stroke = isDark ? '#334155' : '#cbd5e1';
                let badgeClasses =
                  'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200';
                let titleClasses = 'text-slate-900 dark:text-slate-100';

                if (isActive) {
                  fill = isDark ? '#082f49' : '#f0f9ff';
                  stroke = isDark ? '#38bdf8' : '#0284c7';
                  badgeClasses = 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950';
                  titleClasses = 'text-sky-950 dark:text-sky-50';
                } else if (isVisited) {
                  fill = isDark ? '#022c22' : '#ecfdf5';
                  stroke = isDark ? '#10b981' : '#059669';
                  badgeClasses = 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-slate-950';
                  titleClasses = 'text-emerald-950 dark:text-emerald-50';
                } else if (isEntry) {
                  fill = isDark ? '#451a03' : '#fffbeb';
                  stroke = isDark ? '#f59e0b' : '#d97706';
                  badgeClasses =
                    'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100';
                  titleClasses = 'text-amber-950 dark:text-amber-50';
                }

                const shortFile = node.sourceFile
                  ? node.sourceFile.split('/').slice(-2).join('/')
                  : '';
                const halfW = node.width / 2;
                const halfH = node.height / 2;

                return (
                  <g
                    key={node.renderId}
                    data-node-interactive="true"
                    data-testid={`flow-node-${sIdx}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`گام ${sIdx + 1}: ${node.title} (${getFlowLayerLabel(node.layerKind)})`}
                    aria-pressed={isActive}
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => onSelectStep(sIdx)}
                    onKeyDown={(e) => handleKeyActivate(e, sIdx)}
                    onMouseEnter={() => setHoveredRenderId(node.renderId)}
                    onMouseLeave={() => setHoveredRenderId(null)}
                    onFocus={() => setHoveredRenderId(node.renderId)}
                    onBlur={() => setHoveredRenderId(null)}
                    className="cursor-pointer outline-none"
                  >
                    {isActive && (
                      <rect
                        x={-halfW - 4}
                        y={-halfH - 4}
                        width={node.width + 8}
                        height={node.height + 8}
                        rx={14}
                        fill="none"
                        stroke={isDark ? '#38bdf8' : '#0ea5e9'}
                        strokeWidth={2}
                        className="animate-signal-ring"
                      />
                    )}

                    <rect
                      x={-halfW}
                      y={-halfH}
                      width={node.width}
                      height={node.height}
                      rx={11}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={isActive ? 2.5 : 1.5}
                    />

                    <foreignObject
                      x={-halfW + 1}
                      y={-halfH + 1}
                      width={node.width - 2}
                      height={node.height - 2}
                    >
                      <div
                        dir="rtl"
                        className="w-full h-full px-3 py-2 flex flex-col justify-between pointer-events-none overflow-hidden"
                      >
                        {/* Top metadata row: step badge + layer icon/label + phase marker */}
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`inline-flex items-center justify-center min-w-[22px] h-[20px] px-1 rounded-sm font-mono text-[11px] font-bold tabular-nums shrink-0 ${badgeClasses}`}
                            >
                              {sIdx + 1}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 text-[11px] font-medium truncate ${getLayerAccentClasses(
                                node.layerKind,
                                isActive,
                                isVisited
                              )}`}
                            >
                              <LayerIcon layer={node.layerKind} className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">{getFlowLayerLabel(node.layerKind)}</span>
                            </span>
                          </div>
                          {(isEntry || isCompletion) && node.phase && (
                            <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
                              {PHASE_LABEL[node.phase]}
                            </span>
                          )}
                        </div>

                        {/* Primary beginner-friendly Persian headline */}
                        <div
                          className={`text-[12.5px] font-bold leading-[1.35] line-clamp-2 ${titleClasses}`}
                        >
                          {node.title}
                        </div>

                        {/* Secondary technical symbol + file hint + optional I/O transformation */}
                        <div className="space-y-0.5 min-w-0">
                          <div
                            dir="ltr"
                            className="flex items-center justify-between gap-1.5 text-[10.5px] font-mono text-slate-500 dark:text-slate-400 min-w-0"
                          >
                            <span className="truncate font-medium text-slate-600 dark:text-slate-300">
                              {node.label}
                            </span>
                            {shortFile && (
                              <span className="truncate opacity-80 max-w-[46%] shrink-0">
                                {shortFile}
                              </span>
                            )}
                          </div>
                          {node.ioHint && (
                            <div className="text-[10.5px] text-sky-700 dark:text-sky-300 truncate font-medium">
                              {node.ioHint}
                            </div>
                          )}
                        </div>
                      </div>
                    </foreignObject>
                  </g>
                );
              })}
          </g>
        </svg>
      </div>

      {/* Docked Non-Overlapping Info Footer */}
      <div
        dir="rtl"
        data-testid="flow-graph-footer"
        className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 text-xs flex flex-wrap items-center justify-between gap-3 min-h-[54px]"
      >
        {footerNode ? (
          <>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 shrink-0">
                  <LayerIcon layer={footerNode.layerKind} className="w-3.5 h-3.5" />
                  <span>{getFlowLayerLabel(footerNode.layerKind)}</span>
                </span>
                <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {footerNode.isContext ? footerNode.label : footerNode.title}
                </span>
                {footerNode.isContext && footerNode.contextReason && (
                  <span className="text-xs text-slate-600 dark:text-slate-400 truncate">
                    — {footerNode.contextReason}
                  </span>
                )}
                {!footerNode.isContext && footerNode.ioHint && (
                  <span className="text-xs text-sky-700 dark:text-sky-300 truncate">
                    ({footerNode.ioHint})
                  </span>
                )}
              </div>
              {footerNode.sourceFile && (
                <div
                  dir="ltr"
                  className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate text-right"
                >
                  {footerNode.sourceFile}
                </div>
              )}
            </div>
            <div className="flex items-center gap-3 shrink-0 text-xs">
              <span className="hidden sm:inline text-slate-400 dark:text-slate-500">
                اسکرول برای زوم · درگ برای جابه‌جایی
              </span>
              {footerNode.isContext && footerNode.linkedStepIndex !== undefined ? (
                <button
                  type="button"
                  onClick={() => onSelectStep(footerNode.linkedStepIndex!)}
                  className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 font-medium cursor-pointer"
                >
                  <span>رفتن به گام {footerNode.linkedStepIndex + 1}</span>
                  <ArrowLeft className="w-3 h-3" />
                </button>
              ) : footerNode.stepIndex !== null ? (
                <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 font-medium">
                  <span>گام {footerNode.stepIndex + 1} از {walkthrough.steps.length}</span>
                </span>
              ) : null}
            </div>
          </>
        ) : (
          <span className="text-slate-500 dark:text-slate-400">
            برای مشاهده جزئیات، روی هر گام یا وابستگی کلیک کنید.
          </span>
        )}
      </div>
    </div>
  );
};
