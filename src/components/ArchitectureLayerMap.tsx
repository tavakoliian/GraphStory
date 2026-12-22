import React, { useMemo, useState } from 'react';
import {
  Monitor,
  Server,
  ShieldCheck,
  Cpu,
  Database,
  Zap,
  Globe,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  FileCode2,
} from 'lucide-react';
import type { FlowLayerKind, ParsedGraph } from '../types/graphify';
import { buildArchitectureLayers } from '../utils/architectureMap';

interface ArchitectureLayerMapProps {
  graph: ParsedGraph;
}

function LayerGlyph({ kind, className }: { kind: FlowLayerKind; className?: string }) {
  switch (kind) {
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

const LAYER_STYLES: Record<FlowLayerKind, { card: string; iconBg: string; iconText: string; activeBorder: string }> = {
  ui: {
    card: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
    iconBg: 'bg-indigo-50 dark:bg-indigo-950/60',
    iconText: 'text-indigo-700 dark:text-indigo-300',
    activeBorder: 'border-indigo-400 dark:border-indigo-500 ring-1 ring-indigo-300/60 dark:ring-indigo-500/40',
  },
  api: {
    card: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
    iconBg: 'bg-sky-50 dark:bg-sky-950/60',
    iconText: 'text-sky-700 dark:text-sky-300',
    activeBorder: 'border-sky-400 dark:border-sky-500 ring-1 ring-sky-300/60 dark:ring-sky-500/40',
  },
  validation: {
    card: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
    iconBg: 'bg-amber-50 dark:bg-amber-950/60',
    iconText: 'text-amber-700 dark:text-amber-300',
    activeBorder: 'border-amber-400 dark:border-amber-500 ring-1 ring-amber-300/60 dark:ring-amber-500/40',
  },
  logic: {
    card: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
    iconBg: 'bg-slate-100 dark:bg-slate-800',
    iconText: 'text-slate-700 dark:text-slate-300',
    activeBorder: 'border-slate-400 dark:border-slate-500 ring-1 ring-slate-300/60 dark:ring-slate-500/40',
  },
  cache: {
    card: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
    iconBg: 'bg-violet-50 dark:bg-violet-950/60',
    iconText: 'text-violet-700 dark:text-violet-300',
    activeBorder: 'border-violet-400 dark:border-violet-500 ring-1 ring-violet-300/60 dark:ring-violet-500/40',
  },
  db: {
    card: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
    iconBg: 'bg-emerald-50 dark:bg-emerald-950/60',
    iconText: 'text-emerald-700 dark:text-emerald-300',
    activeBorder: 'border-emerald-400 dark:border-emerald-500 ring-1 ring-emerald-300/60 dark:ring-emerald-500/40',
  },
  external: {
    card: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800',
    iconBg: 'bg-rose-50 dark:bg-rose-950/60',
    iconText: 'text-rose-700 dark:text-rose-300',
    activeBorder: 'border-rose-400 dark:border-rose-500 ring-1 ring-rose-300/60 dark:ring-rose-500/40',
  },
};

export const ArchitectureLayerMap: React.FC<ArchitectureLayerMapProps> = ({ graph }) => {
  const data = useMemo(() => buildArchitectureLayers(graph), [graph]);
  const [selectedKind, setSelectedKind] = useState<FlowLayerKind | null>(null);

  if (data.layers.length === 0) return null;

  const selectedLayer = data.layers.find((l) => l.kind === selectedKind) ?? null;

  return (
    <section
      data-testid="architecture-layer-map"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            نقشه کلی لایه‌های پروژه
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            جریان ارتباط بین بخش‌های اصلی کد از راست به چپ. روی هر لایه کلیک کنید تا فایل‌های کلیدی و اتصال‌های آن را ببینید.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>{data.layers.length} لایه</span>
          <span aria-hidden="true">·</span>
          <span>{data.totalFiles} فایل</span>
          {data.totalCrossLayerEdges > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>{data.totalCrossLayerEdges} ارتباط میان‌لایه</span>
            </>
          )}
        </div>
      </div>

      {/* Responsive RTL Layer Flow Strip */}
      <div className="flex flex-wrap items-stretch gap-2.5">
        {data.layers.map((layer, idx) => {
          const styles = LAYER_STYLES[layer.kind];
          const isSelected = selectedKind === layer.kind;
          const nextLayer = data.layers[idx + 1];
          const flowToNext = nextLayer
            ? data.flows.find((f) => f.from === layer.kind && f.to === nextLayer.kind)
            : undefined;

          return (
            <React.Fragment key={layer.kind}>
              <button
                type="button"
                onClick={() => setSelectedKind((prev) => (prev === layer.kind ? null : layer.kind))}
                aria-expanded={isSelected}
                className={`flex-1 min-w-[148px] text-right rounded-xl border p-3.5 transition-all cursor-pointer flex flex-col justify-between gap-2.5 ${styles.card} ${
                  isSelected
                    ? styles.activeBorder
                    : 'hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`p-2 rounded-lg ${styles.iconBg} ${styles.iconText}`}>
                    <LayerGlyph kind={layer.kind} className="w-4 h-4" />
                  </span>
                  {isSelected ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </div>

                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {layer.title}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {layer.fileCount > 0 ? `${layer.fileCount} فایل · ` : ''}
                    {layer.symbolCount} گره
                  </div>
                </div>
              </button>

              {nextLayer && (
                <div
                  className="hidden lg:flex flex-col items-center justify-center px-0.5 text-slate-400 dark:text-slate-500 shrink-0"
                  aria-hidden="true"
                >
                  <ArrowLeft className="w-4 h-4" />
                  {flowToNext && (
                    <span className="text-[10px] font-mono tabular-nums text-sky-700 dark:text-sky-400 mt-0.5">
                      {flowToNext.count}
                    </span>
                  )}
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Expandable detail panel for selected layer */}
      {selectedLayer && (
        <div
          data-testid="architecture-layer-detail"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <LayerGlyph
                kind={selectedLayer.kind}
                className={`w-4 h-4 ${LAYER_STYLES[selectedLayer.kind].iconText}`}
              />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {selectedLayer.title}
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                — {selectedLayer.description}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                فایل‌های کلیدی این لایه
              </div>
              {selectedLayer.sampleFiles.length > 0 ? (
                <ul className="space-y-1.5">
                  {selectedLayer.sampleFiles.map((filePath) => (
                    <li
                      key={filePath}
                      className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 min-w-0"
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span dir="ltr" className="font-mono text-[11px] truncate">
                        {filePath}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  مسیر فایل مستقیمی برای گره‌های این لایه ثبت نشده است.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                ارتباط خروجی به سایر لایه‌ها
              </div>
              {selectedLayer.outgoingEdges.length > 0 ? (
                <ul className="space-y-1.5">
                  {selectedLayer.outgoingEdges.map((edge) => (
                    <li
                      key={edge.to}
                      className="flex items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-1.5"
                    >
                      <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200 font-medium">
                        <ArrowLeft className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                        <span>{edge.toTitle}</span>
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                        {edge.count} یال
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  این لایه نقطه پایانی جریان است یا ارتباط خروجی مستقیمی با لایه دیگری ندارد.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
