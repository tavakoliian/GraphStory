import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronsDownUp,
  ChevronsUpDown,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Lock,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  HEAVY_FOLDER_WARNING_EXAMPLES,
  buildNodeCheckStateMap,
  computeTreeSelectionStats,
  filterTreeByQuery,
  setAllToggleableSelection,
  toggleTreeNodeSelection,
  type FileTreeNode,
  type NodeCheckState,
} from '../utils/projectFileTree';
import type { StagedProjectFolder } from '../utils/projectFolderReader';
import { formatBytes } from '../utils/uploadProgress';

interface ProjectFileTreeSelectorProps {
  staged: StagedProjectFolder;
  excludedPaths: Set<string>;
  planTitle: string;
  isLoading: boolean;
  onChangeExcludedPaths: (next: Set<string>) => void;
  onStartAnalysis: () => void;
  onCancel: () => void;
}

const CODE_ICON_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.cs',
  '.vue',
  '.svelte',
  '.sql',
  '.prisma',
  '.css',
  '.scss',
  '.html',
]);

function getFileIcon(name: string, muted: boolean) {
  const dot = name.lastIndexOf('.');
  const ext = dot !== -1 ? name.slice(dot).toLowerCase() : '';
  const colorClass = muted
    ? 'text-slate-400 dark:text-slate-600'
    : CODE_ICON_EXTS.has(ext)
      ? 'text-sky-600 dark:text-sky-400'
      : 'text-slate-500 dark:text-slate-400';
  return CODE_ICON_EXTS.has(ext) ? (
    <FileCode2 className={`w-4 h-4 shrink-0 ${colorClass}`} />
  ) : (
    <FileText className={`w-4 h-4 shrink-0 ${colorClass}`} />
  );
}

interface TriCheckboxProps {
  state: NodeCheckState;
  disabled?: boolean;
  isRequired?: boolean;
  label: string;
  testId?: string;
  onChange: () => void;
}

const TriCheckbox: React.FC<TriCheckboxProps> = ({
  state,
  disabled = false,
  isRequired = false,
  label,
  testId,
  onChange,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = state === 'indeterminate';
    }
  }, [state]);

  return (
    <input
      ref={inputRef}
      type="checkbox"
      data-testid={testId}
      checked={state === 'checked'}
      disabled={disabled}
      onChange={onChange}
      aria-label={label}
      className={`w-4 h-4 rounded border-slate-300 dark:border-slate-600 focus:ring-sky-500 cursor-pointer shrink-0 ${
        isRequired
          ? 'accent-emerald-600 opacity-90 disabled:cursor-not-allowed'
          : 'accent-sky-600 disabled:opacity-50 disabled:cursor-not-allowed'
      }`}
    />
  );
};

interface TreeRowProps {
  node: FileTreeNode;
  depth: number;
  checkStateMap: Map<string, NodeCheckState>;
  expandedDirs: Set<string>;
  forceExpand: boolean;
  renderChildren?: boolean;
  onToggleExpand: (path: string) => void;
  onToggleCheck: (node: FileTreeNode) => void;
}

const VIRTUALIZE_THRESHOLD = 250;
const VIRTUAL_ROW_HEIGHT = 34;
const VIRTUAL_OVERSCAN = 12;

const TreeRow: React.FC<TreeRowProps> = ({
  node,
  depth,
  checkStateMap,
  expandedDirs,
  forceExpand,
  renderChildren = true,
  onToggleExpand,
  onToggleCheck,
}) => {
  const isFolder = node.kind === 'folder';
  const hasVisibleChildren = isFolder && !node.isCollapsedIgnoredDir && node.children.length > 0;
  const isExpanded = hasVisibleChildren && (forceExpand || expandedDirs.has(node.path));
  const checkState: NodeCheckState =
    checkStateMap.get(node.path) ?? (node.isRequired ? 'checked' : 'unchecked');
  const isDisabled = node.isRequired || node.isAutoLockedIgnore;
  const isMuted = checkState === 'unchecked' || node.isAutoLockedIgnore;

  return (
    <div>
      <div
        data-testid={`tree-row-${node.path}`}
        style={{ paddingRight: `${depth * 20 + 8}px` }}
        className={`group flex items-center justify-between gap-2 pl-3 py-1.5 rounded-lg text-[13px] transition-colors ${
          node.isAutoLockedIgnore
            ? 'bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/80 dark:hover:bg-amber-950/25'
            : checkState === 'unchecked'
              ? 'opacity-65 hover:opacity-90 hover:bg-slate-100/80 dark:hover:bg-slate-800/50'
              : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {/* Expand/collapse chevron for folders */}
          {hasVisibleChildren ? (
            <button
              type="button"
              onClick={() => onToggleExpand(node.path)}
              aria-label={isExpanded ? `بستن پوشه ${node.name}` : `باز کردن پوشه ${node.name}`}
              className="w-5 h-5 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700/70 cursor-pointer shrink-0"
            >
              {isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronLeft className="w-3.5 h-3.5" />
              )}
            </button>
          ) : (
            <span className="w-5 h-5 shrink-0" aria-hidden="true" />
          )}

          {/* Tri-state checkbox */}
          <TriCheckbox
            state={checkState}
            disabled={isDisabled}
            isRequired={node.isRequired}
            testId={`tree-checkbox-${node.path}`}
            label={
              node.isRequired
                ? `${node.name} (ضروری برای تحلیل گراف)`
                : node.isAutoLockedIgnore
                  ? `${node.name} (حذف‌شده به‌صورت خودکار)`
                  : `انتخاب ${node.name} برای ارسال به مدل`
            }
            onChange={() => onToggleCheck(node)}
          />

          {/* Icon + Name */}
          <button
            type="button"
            onClick={() => {
              if (hasVisibleChildren) {
                onToggleExpand(node.path);
              } else if (!isDisabled) {
                onToggleCheck(node);
              }
            }}
            className="flex items-center gap-2 min-w-0 text-right cursor-pointer flex-1"
          >
            {isFolder ? (
              isExpanded ? (
                <FolderOpen
                  className={`w-4 h-4 shrink-0 ${
                    node.isAutoLockedIgnore
                      ? 'text-amber-600/80 dark:text-amber-400/80'
                      : isMuted
                        ? 'text-slate-400 dark:text-slate-600'
                        : 'text-amber-500 dark:text-amber-400'
                  }`}
                />
              ) : (
                <Folder
                  className={`w-4 h-4 shrink-0 ${
                    node.isAutoLockedIgnore
                      ? 'text-amber-600/80 dark:text-amber-400/80'
                      : isMuted
                        ? 'text-slate-400 dark:text-slate-600'
                        : 'text-amber-500 dark:text-amber-400'
                  }`}
                />
              )
            ) : (
              getFileIcon(node.name, isMuted)
            )}

            <span
              dir="ltr"
              className={`font-mono text-xs truncate ${
                node.isAutoLockedIgnore
                  ? 'text-amber-900/80 dark:text-amber-200/80 line-through'
                  : checkState === 'unchecked'
                    ? 'text-slate-500 dark:text-slate-500 line-through'
                    : isFolder
                      ? 'font-semibold text-slate-800 dark:text-slate-100'
                      : 'text-slate-700 dark:text-slate-200'
              }`}
            >
              {node.name}
              {isFolder ? '/' : ''}
            </span>
          </button>

          {/* Inline subtle status indicator */}
          {node.isRequired && (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/60 shrink-0">
              <Lock className="w-2.5 h-2.5" />
              ضروری
            </span>
          )}
          {node.isAutoLockedIgnore && !node.isRequired && (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100/80 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/60 shrink-0">
              حذف خودکار
            </span>
          )}
          {!node.isAutoLockedIgnore && node.isIgnoredByDefault && !node.isRequired && (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">
              پیشنهاد حذف
            </span>
          )}
        </div>

        {/* Metadata (file count / size) */}
        <div
          dir="ltr"
          className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0"
        >
          {isFolder && node.fileCount > 0 && (
            <span>{node.fileCount} files</span>
          )}
          {node.size > 0 && <span>{formatBytes(node.size)}</span>}
        </div>
      </div>

      {/* Children with crisp vertical hierarchy line (only in non-virtualized mode) */}
      {renderChildren && isExpanded && hasVisibleChildren && (
        <div
          className="relative mr-3 border-r border-slate-200/90 dark:border-slate-800 space-y-0.5 mt-0.5"
        >
          {node.children.map((child) => (
            <TreeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              checkStateMap={checkStateMap}
              expandedDirs={expandedDirs}
              forceExpand={forceExpand}
              renderChildren={true}
              onToggleExpand={onToggleExpand}
              onToggleCheck={onToggleCheck}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const ProjectFileTreeSelector: React.FC<ProjectFileTreeSelectorProps> = ({
  staged,
  excludedPaths,
  planTitle,
  isLoading,
  onChangeExcludedPaths,
  onStartAnalysis,
  onCancel,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const treeContainerRef = useRef<HTMLDivElement | null>(null);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const root of staged.fileTree) {
      if (root.kind === 'folder' && !root.isIgnoredByDefault && root.children.length <= 25) {
        initial.add(root.path);
      }
    }
    return initial;
  });

  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(searchQuery), 150);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  // Reset expanded dirs whenever a new folder is staged
  useEffect(() => {
    const initial = new Set<string>();
    for (const root of staged.fileTree) {
      if (root.kind === 'folder' && !root.isIgnoredByDefault && root.children.length <= 25) {
        initial.add(root.path);
      }
    }
    setExpandedDirs(initial);
    setSearchQuery('');
    setDebouncedQuery('');
    setScrollTop(0);
    if (treeContainerRef.current) treeContainerRef.current.scrollTop = 0;
  }, [staged]);

  const allFolderPaths = useMemo(() => {
    const list: string[] = [];
    const walk = (nodes: FileTreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'folder' && !n.isCollapsedIgnoredDir && n.children.length > 0) {
          list.push(n.path);
          walk(n.children);
        }
      }
    };
    walk(staged.fileTree);
    return list;
  }, [staged.fileTree]);

  const visibleTree = useMemo(
    () => filterTreeByQuery(staged.fileTree, debouncedQuery),
    [staged.fileTree, debouncedQuery]
  );

  const checkStateMap = useMemo(
    () => buildNodeCheckStateMap(staged.fileTree, excludedPaths),
    [staged.fileTree, excludedPaths]
  );

  const forceExpand = Boolean(debouncedQuery.trim());

  const flatVisibleRows = useMemo(() => {
    const rows: Array<{ node: FileTreeNode; depth: number }> = [];
    const walk = (nodes: FileTreeNode[], depth: number) => {
      for (const n of nodes) {
        rows.push({ node: n, depth });
        const hasKids = n.kind === 'folder' && !n.isCollapsedIgnoredDir && n.children.length > 0;
        if (hasKids && (forceExpand || expandedDirs.has(n.path))) {
          walk(n.children, depth + 1);
        }
      }
    };
    walk(visibleTree, 0);
    return rows;
  }, [visibleTree, expandedDirs, forceExpand]);

  const useVirtualization = flatVisibleRows.length > VIRTUALIZE_THRESHOLD;

  const stats = useMemo(
    () => computeTreeSelectionStats(staged.fileTree, excludedPaths),
    [staged.fileTree, excludedPaths]
  );

  const handleToggleExpand = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const handleToggleCheck = (node: FileTreeNode) => {
    const next = toggleTreeNodeSelection(node, excludedPaths, staged.fileTree);
    onChangeExcludedPaths(next);
  };

  const handleExpandAll = () => {
    setExpandedDirs(new Set(allFolderPaths));
  };

  const handleCollapseAll = () => {
    setExpandedDirs(new Set());
    setScrollTop(0);
    if (treeContainerRef.current) treeContainerRef.current.scrollTop = 0;
  };

  const allExpanded = allFolderPaths.length > 0 && expandedDirs.size >= allFolderPaths.length;

  return (
    <section
      aria-label="ساختار درختی فایل‌های پروژه برای انتخاب موارد ارسالی به مدل"
      data-testid="project-file-tree-panel"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/70">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-400 flex items-center justify-center shrink-0">
            <FolderOpen className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                انتخاب پوشه‌ها و فایل‌های ارسالی به مدل
              </h2>
              <span
                dir="ltr"
                className="font-mono text-xs px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300 truncate max-w-[200px]"
              >
                {staged.projectFolderName}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تیک موارد اضافی را بردارید تا فقط فایل‌های مورد نیاز شما به مدل ارسال شوند.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <div className="text-left space-y-0.5">
            <p className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {stats.includedFiles.toLocaleString('fa-IR')} فایل انتخاب‌شده
            </p>
            <div className="flex flex-wrap items-center justify-end gap-x-2 text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1">
                <span>حجم:</span>
                <bdi dir="ltr" className="font-mono tabular-nums">
                  {formatBytes(stats.includedBytes)}
                </bdi>
              </span>
              {stats.excludedSelectableFiles > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {stats.excludedSelectableFiles.toLocaleString('fa-IR')} حذف‌شده
                  </span>
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isLoading}
            aria-label="لغو و تغییر پوشه"
            title="لغو و تغییر پوشه"
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Warning Box about heavy / unnecessary folders across languages */}
      <div
        role="note"
        data-testid="heavy-folders-warning"
        className="mx-5 mt-4 rounded-xl border border-amber-200/90 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 space-y-2.5"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4.5 h-4.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs leading-relaxed text-amber-950 dark:text-amber-100">
            <p className="font-semibold text-[13px]">
              هشدار پیش از ارسال: پوشه‌ها و فایل‌های اضافی را از لیست حذف کنید
            </p>
            <p className="text-amber-900/90 dark:text-amber-200/90">
              ارسال پوشه‌های حجیم وابستگی‌ها، بیلد یا کش باعث افزایش شدید مصرف توکن، کندی و خطای مدل می‌شود.
              پوشه‌های استاندارد زیر به‌صورت خودکار غیرفعال شده‌اند؛ لطفاً سایر پوشه‌های غیرضروری پروژه خود را هم بررسی و تیک آن‌ها را بردارید:
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 pr-7">
          {HEAVY_FOLDER_WARNING_EXAMPLES.map((item) => (
            <div
              key={item.ecosystem}
              className="rounded-lg bg-white/75 dark:bg-slate-900/60 border border-amber-200/70 dark:border-amber-800/50 px-2.5 py-1.5 text-[11px]"
            >
              <span className="font-semibold text-amber-950 dark:text-amber-200 block">
                {item.ecosystem}
              </span>
              <code dir="ltr" className="font-mono text-[10.5px] text-amber-800 dark:text-amber-300/90">
                {item.folders}
              </code>
            </div>
          ))}
        </div>

        {staged.detectedIgnoredFolders.length > 0 && (
          <div className="pr-7 pt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-amber-900 dark:text-amber-200">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
            <span className="font-medium">شناسایی و غیرفعال‌شده در این پروژه:</span>
            {staged.detectedIgnoredFolders.map((name) => (
              <code
                key={name}
                dir="ltr"
                className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-amber-200/60 dark:bg-amber-900/60 text-amber-950 dark:text-amber-100"
              >
                {name}/
              </code>
            ))}
          </div>
        )}
      </div>

      {/* Tree Toolbar */}
      <div className="px-5 pt-4 pb-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="جستجو در نام پوشه یا فایل..."
            data-testid="tree-search-input"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-9 pl-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => onChangeExcludedPaths(setAllToggleableSelection(staged.fileTree, true))}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
          >
            انتخاب همه
          </button>
          <button
            type="button"
            onClick={() => onChangeExcludedPaths(setAllToggleableSelection(staged.fileTree, false))}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
          >
            لغو انتخاب همه
          </button>
          <button
            type="button"
            onClick={() => onChangeExcludedPaths(new Set(staged.defaultExcludedPaths))}
            title="بازنشانی به حالت پیشنهادی"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            پیشنهادی
          </button>
          <button
            type="button"
            onClick={allExpanded ? handleCollapseAll : handleExpandAll}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
          >
            {allExpanded ? (
              <>
                <ChevronsDownUp className="w-3.5 h-3.5" />
                بستن همه
              </>
            ) : (
              <>
                <ChevronsUpDown className="w-3.5 h-3.5" />
                باز کردن همه
              </>
            )}
          </button>
        </div>
      </div>

      {/* Scrollable Hierarchical Tree (auto-virtualizes above 250 expanded rows) */}
      <div
        ref={treeContainerRef}
        role="tree"
        aria-label="درخت فایل‌ها و پوشه‌های پروژه"
        onScroll={(e) => {
          if (useVirtualization) {
            setScrollTop(e.currentTarget.scrollTop);
          }
        }}
        className="mx-5 mb-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/50 max-h-[430px] overflow-y-auto p-2 space-y-0.5"
      >
        {visibleTree.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            موردی مطابق جستجوی «{searchQuery}» یافت نشد.
          </div>
        ) : useVirtualization ? (
          (() => {
            const totalHeight = flatVisibleRows.length * VIRTUAL_ROW_HEIGHT;
            const viewportHeight = 430;
            const startIdx = Math.max(
              0,
              Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN
            );
            const endIdx = Math.min(
              flatVisibleRows.length,
              Math.ceil((scrollTop + viewportHeight) / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN
            );
            const slice = flatVisibleRows.slice(startIdx, endIdx);
            return (
              <div style={{ height: `${totalHeight}px`, position: 'relative' }}>
                <div
                  style={{
                    transform: `translateY(${startIdx * VIRTUAL_ROW_HEIGHT}px)`,
                  }}
                >
                  {slice.map(({ node, depth }) => (
                    <div key={node.id} style={{ height: `${VIRTUAL_ROW_HEIGHT}px` }}>
                      <TreeRow
                        node={node}
                        depth={depth}
                        checkStateMap={checkStateMap}
                        expandedDirs={expandedDirs}
                        forceExpand={forceExpand}
                        renderChildren={false}
                        onToggleExpand={handleToggleExpand}
                        onToggleCheck={handleToggleCheck}
                      />
                    </div>
                  ))}
                </div>
              </div>
            );
          })()
        ) : (
          visibleTree.map((node) => (
            <TreeRow
              key={node.id}
              node={node}
              depth={0}
              checkStateMap={checkStateMap}
              expandedDirs={expandedDirs}
              forceExpand={forceExpand}
              renderChildren={true}
              onToggleExpand={handleToggleExpand}
              onToggleCheck={handleToggleCheck}
            />
          ))
        )}
      </div>

      {/* Action Footer with Start button */}
      <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-600 dark:text-slate-400">
          {stats.autoIgnoredDirs > 0 ? (
            <span>
              {stats.autoIgnoredDirs.toLocaleString('fa-IR')} پوشه سنگین به‌صورت خودکار کنار گذاشته شد
              {stats.autoIgnoredFiles > 0 && ` (${stats.autoIgnoredFiles.toLocaleString('fa-IR')} فایل)`}
            </span>
          ) : (
            <span>فایل‌های تیک‌خورده پس از کلیک روی «شروع» بررسی و به مدل ارسال می‌شوند.</span>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={isLoading}
            onClick={onCancel}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            انصراف
          </button>
          <button
            type="button"
            data-testid="start-analysis-button"
            disabled={isLoading}
            onClick={onStartAnalysis}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500 disabled:bg-emerald-300 dark:disabled:bg-emerald-900 text-white text-sm font-semibold transition-colors cursor-pointer shadow-xs whitespace-nowrap"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>
              شروع تحلیل ({planTitle})
            </span>
          </button>
        </div>
      </div>
    </section>
  );
};
