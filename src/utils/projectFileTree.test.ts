import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProjectFileTree,
  classifyRelativePath,
  computeTreeSelectionStats,
  detectIgnoredFoldersPresent,
  filterGraphByExcludedPaths,
  filterTreeByQuery,
  getDefaultExcludedPaths,
  getNodeCheckState,
  isPathExcludedBySelection,
  setAllToggleableSelection,
  toggleTreeNodeSelection,
  type StagedFileEntry,
} from './projectFileTree';
import type { ParsedGraph } from '../types/graphify';

const sampleEntries: StagedFileEntry[] = [
  {
    relPath: 'graphify-out/graph.html',
    size: 2048,
    isIgnoredByDefault: false,
    isAutoLockedIgnore: false,
    isRequired: true,
  },
  {
    relPath: 'graphify-out/GRAPH_REPORT.md',
    size: 1024,
    isIgnoredByDefault: false,
    isAutoLockedIgnore: false,
    isRequired: true,
  },
  {
    relPath: 'src/index.ts',
    size: 500,
    isIgnoredByDefault: false,
    isAutoLockedIgnore: false,
  },
  {
    relPath: 'src/utils/math.ts',
    size: 300,
    isIgnoredByDefault: false,
    isAutoLockedIgnore: false,
  },
  {
    relPath: 'tests/math.test.ts',
    size: 400,
    isIgnoredByDefault: false,
    isAutoLockedIgnore: false,
  },
  {
    relPath: 'node_modules',
    size: 50_000,
    isIgnoredByDefault: true,
    isAutoLockedIgnore: true,
    ignoreReason: 'dependency-dir',
    isCollapsedIgnoredDir: true,
    collapsedFileCount: 120,
  },
  {
    relPath: 'Pods/Foo.h',
    size: 600,
    isIgnoredByDefault: true,
    isAutoLockedIgnore: false,
    ignoreReason: 'dependency-dir',
  },
  {
    relPath: 'package-lock.json',
    size: 9000,
    isIgnoredByDefault: true,
    isAutoLockedIgnore: true,
    ignoreReason: 'lockfile',
  },
];

test('buildProjectFileTree sorts folders before files and rolls up sizes/counts', () => {
  const tree = buildProjectFileTree(sampleEntries);
  assert.equal(tree[0].kind, 'folder');
  assert.equal(tree[tree.length - 1].kind, 'file');
  assert.equal(tree[tree.length - 1].name, 'package-lock.json');

  const src = tree.find((n) => n.name === 'src');
  assert.ok(src);
  assert.equal(src.fileCount, 2);
  assert.equal(src.size, 800);

  const nm = tree.find((n) => n.name === 'node_modules');
  assert.ok(nm);
  assert.equal(nm.isAutoLockedIgnore, true);
  assert.equal(nm.fileCount, 120);
  assert.equal(nm.size, 50_000);
});

test('default exclusions, tri-state folder toggle, and required file lock work properly', () => {
  const tree = buildProjectFileTree(sampleEntries);
  const defaults = getDefaultExcludedPaths(tree);

  assert.equal(defaults.has('Pods/Foo.h'), true);
  assert.equal(defaults.has('package-lock.json'), true);
  assert.equal(defaults.has('graphify-out/graph.html'), false);
  assert.equal(defaults.has('src/index.ts'), false);

  const src = tree.find((n) => n.name === 'src')!;
  assert.equal(getNodeCheckState(src, defaults), 'checked');

  // Uncheck a single file inside src -> parent folder becomes indeterminate
  const srcIndex = src.children.find((c) => c.name === 'index.ts')!;
  const afterOneUncheck = toggleTreeNodeSelection(srcIndex, defaults);
  assert.equal(afterOneUncheck.has('src/index.ts'), true);
  assert.equal(getNodeCheckState(src, afterOneUncheck), 'indeterminate');

  // Toggling indeterminate parent re-checks all children
  const afterParentToggle = toggleTreeNodeSelection(src, afterOneUncheck);
  assert.equal(afterParentToggle.has('src/index.ts'), false);
  assert.equal(getNodeCheckState(src, afterParentToggle), 'checked');

  // Toggling required Graphify file leaves it checked
  const graphifyDir = tree.find((n) => n.name === 'graphify-out')!;
  const graphHtml = graphifyDir.children.find((c) => c.name === 'graph.html')!;
  const afterReqToggle = toggleTreeNodeSelection(graphHtml, defaults);
  assert.equal(getNodeCheckState(graphHtml, afterReqToggle), 'checked');
  assert.equal(afterReqToggle.has('graphify-out/graph.html'), false);
});

test('detectIgnoredFoldersPresent and classifyRelativePath flag multi-language heavy folders', () => {
  const tree = buildProjectFileTree(sampleEntries);
  const detected = detectIgnoredFoldersPresent(tree);
  assert.deepEqual(detected, ['node_modules', 'Pods']);

  const phpVendor = classifyRelativePath('api/vendor/autoload.php');
  assert.equal(phpVendor.isIgnoredByDefault, true);
  assert.equal(phpVendor.isAutoLockedIgnore, true);
  assert.equal(phpVendor.matchedIgnoredDirPath, 'api/vendor');

  const pyVenv = classifyRelativePath('backend/.venv/lib/python3.11/site.py');
  assert.equal(pyVenv.isIgnoredByDefault, true);
  assert.equal(pyVenv.isAutoLockedIgnore, true);

  const iosPods = classifyRelativePath('ios/Pods/AFNetworking/main.m');
  assert.equal(iosPods.isIgnoredByDefault, true);
  assert.equal(iosPods.isAutoLockedIgnore, false);

  const normalSrc = classifyRelativePath('src/components/Button.tsx');
  assert.equal(normalSrc.isIgnoredByDefault, false);
});

test('filterTreeByQuery, setAllToggleableSelection, and computeTreeSelectionStats stay consistent', () => {
  const tree = buildProjectFileTree(sampleEntries);
  const filtered = filterTreeByQuery(tree, 'math');
  assert.equal(filtered.length, 2); // src & tests

  const noneIncluded = setAllToggleableSelection(tree, false);
  const statsNone = computeTreeSelectionStats(tree, noneIncluded);
  assert.equal(statsNone.includedFiles, 2); // only required graphify-out files
  assert.equal(statsNone.excludedSelectableFiles, 4); // src/index, src/utils/math, tests/math, Pods/Foo.h
  assert.equal(statsNone.autoIgnoredDirs, 1);
  assert.equal(statsNone.autoIgnoredFiles, 121); // 120 collapsed in node_modules + package-lock.json

  const allIncluded = setAllToggleableSelection(tree, true);
  const statsAll = computeTreeSelectionStats(tree, allIncluded);
  assert.equal(statsAll.includedFiles, 6);
  assert.equal(statsAll.excludedSelectableFiles, 0);
});

test('filterGraphByExcludedPaths removes excluded nodes and dangling edges', () => {
  const graph: ParsedGraph = {
    nodes: [
      { id: 'n1', label: 'index', community: 0, source_file: 'src/index.ts' },
      { id: 'n2', label: 'math', community: 0, source_file: 'src/utils/math.ts' },
      { id: 'n3', label: 'testMath', community: 0, source_file: 'tests/math.test.ts' },
    ],
    edges: [
      { from: 'n1', to: 'n2', label: 'calls' },
      { from: 'n3', to: 'n2', label: 'calls' },
    ],
    legend: [],
    report: {
      projectName: 'demo',
      date: '',
      summaryLines: [],
      godNodes: [],
      communities: [],
      surprisingConnections: [],
      rawMarkdown: '',
    },
  };

  const excluded = new Set(['tests/math.test.ts']);
  assert.equal(isPathExcludedBySelection('tests/math.test.ts', excluded), true);
  assert.equal(isPathExcludedBySelection('src/index.ts', excluded), false);

  const filtered = filterGraphByExcludedPaths(graph, excluded);
  assert.equal(filtered.nodes.length, 2);
  assert.equal(filtered.edges.length, 1);
  assert.equal(filtered.edges[0].from, 'n1');
});

test('folder toggle collapses to single prefix, re-enabling child expands ancestor, and case-insensitive dirs are caught', async () => {
  const { buildNodeCheckStateMap } = await import('./projectFileTree');
  const tree = buildProjectFileTree(sampleEntries);

  const src = tree.find((n) => n.name === 'src')!;
  const afterFolderUncheck = toggleTreeNodeSelection(src, new Set(), tree);
  assert.deepEqual(Array.from(afterFolderUncheck), ['src']);
  assert.equal(getNodeCheckState(src, afterFolderUncheck), 'unchecked');

  const statsAfter = computeTreeSelectionStats(tree, afterFolderUncheck);
  assert.equal(statsAfter.excludedSelectableFiles, 2);

  // Re-checking a single nested file expands just the ancestor so sibling stays excluded
  const utils = src.children.find((c) => c.name === 'utils')!;
  const math = utils.children.find((c) => c.name === 'math.ts')!;
  const afterChildRecheck = toggleTreeNodeSelection(math, afterFolderUncheck, tree);
  assert.equal(afterChildRecheck.has('src/index.ts'), true);
  assert.equal(afterChildRecheck.has('src/utils/math.ts'), false);
  assert.equal(getNodeCheckState(src, afterChildRecheck), 'indeterminate');

  const stateMap = buildNodeCheckStateMap(tree, afterChildRecheck);
  assert.equal(stateMap.get('src'), 'indeterminate');
  assert.equal(stateMap.get('src/index.ts'), 'unchecked');
  assert.equal(stateMap.get('src/utils/math.ts'), 'checked');

  // Case-insensitive heavy dirs
  assert.equal(classifyRelativePath('api/VENDOR/pkg/index.php').isAutoLockedIgnore, true);
  assert.equal(classifyRelativePath('web/Build/app.js').isAutoLockedIgnore, true);

  // Prefix exclusion also filters graph nodes properly
  const graph: ParsedGraph = {
    nodes: [
      { id: 'n1', label: 'a', community: 0, source_file: 'src/index.ts' },
      { id: 'n2', label: 'b', community: 0, source_file: 'src/utils/math.ts' },
      { id: 'n3', label: 'c', community: 0, source_file: 'tests/math.test.ts' },
    ],
    edges: [{ from: 'n1', to: 'n2', label: 'calls' }],
    legend: [],
    report: {
      projectName: 'demo',
      date: '',
      summaryLines: [],
      godNodes: [],
      communities: [],
      surprisingConnections: [],
      rawMarkdown: '',
    },
  };
  const filteredByFolder = filterGraphByExcludedPaths(graph, afterFolderUncheck);
  assert.deepEqual(
    filteredByFolder.nodes.map((n) => n.id),
    ['n3']
  );
  assert.equal(filteredByFolder.edges.length, 0);
});
