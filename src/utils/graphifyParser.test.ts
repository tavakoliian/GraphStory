import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProjectDigestForAI,
  extractFeatureSubgraph,
  parseGraphifyFiles,
} from './graphifyParser';

const SAMPLE_HTML = `
<script>
const RAW_NODES = [
  { "id": "src_main", "label": "main", "source_file": "src/main.ts", "degree": 5 },
  { "id": "src_auth", "label": "loginHandler", "source_file": "src/auth.ts", "degree": 4 },
  { "id": "nm_express", "label": "Router", "source_file": "node_modules/express/lib/router/index.js", "degree": 50 },
  { "id": "nm_win", "label": "Helper", "source_file": "apps\\\\web\\\\node_modules\\\\pkg\\\\index.js", "degree": 20 }
];
const RAW_EDGES = [
  { "from": "src_main", "to": "src_auth", "label": "calls" },
  { "from": "src_auth", "to": "nm_express", "label": "imports" },
  { "from": "nm_express", "to": "nm_win", "label": "calls" }
];
const LEGEND = [];
</script>
`;

const SAMPLE_MD = `# Graph Report - demo-app (2026-12-16)
## Summary
- Core TypeScript service.

## God Nodes
1. \`node_modules/express/lib/router/index.js\` - 50 edges
2. \`src/main.ts\` - 5 edges

## Surprising Connections
- \`node_modules/express/lib/router/index.js\` -> \`src/auth.ts\`
- \`src/main.ts\` -> \`src/auth.ts\`

## Communities
### Community 0 - "App"
Cohesion: 0.9
Nodes (2): src/main.ts, node_modules/express/lib/router/index.js
`;

test('parseGraphifyFiles drops node_modules nodes and dangling edges', () => {
  const parsed = parseGraphifyFiles(SAMPLE_HTML, SAMPLE_MD);
  assert.deepEqual(
    parsed.nodes.map((n) => n.id),
    ['src_main', 'src_auth']
  );
  assert.deepEqual(parsed.edges, [{ from: 'src_main', to: 'src_auth', label: 'calls' }]);
});

test('buildProjectDigestForAI excludes node_modules from indexed paths and report summaries', () => {
  const parsed = parseGraphifyFiles(SAMPLE_HTML, SAMPLE_MD);
  const digest = buildProjectDigestForAI(parsed, [
    'src/main.ts',
    'src/auth.ts',
    'node_modules/express/index.js',
    'packages/ui/node_modules/react/index.js',
  ]);

  assert.equal(digest.totalSourceFilesIndexed, 2);
  assert.deepEqual(digest.sampleIndexedPaths, ['src/main.ts', 'src/auth.ts']);
  assert.deepEqual(
    digest.rankedFiles.map((f) => f.file),
    ['src/main.ts', 'src/auth.ts']
  );
  assert.deepEqual(digest.godNodes, [{ label: 'src/main.ts', edges: 5 }]);
  assert.deepEqual(digest.surprisingConnections, ['`src/main.ts` -> `src/auth.ts`']);
  assert.deepEqual(digest.communities[0].sampleNodes, ['src/main.ts']);
});

test('extractFeatureSubgraph never includes node_modules nodes even if referenced by feature', () => {
  const parsed = parseGraphifyFiles(SAMPLE_HTML, SAMPLE_MD);
  const sub = extractFeatureSubgraph(parsed, {
    id: 'auth',
    title: 'ورود کاربر',
    summary: 'بررسی نشست',
    category: 'احراز هویت',
    entryNodeId: 'src_main',
    entryFile: 'src/main.ts',
    involvedNodeIds: ['src_main', 'nm_express'],
    involvedFiles: ['src/auth.ts', 'node_modules/express/lib/router/index.js'],
    outcomeSummary: 'موفق',
  });

  assert.deepEqual(
    sub.nodes.map((n) => n.id),
    ['src_main', 'src_auth']
  );
  assert.deepEqual(sub.edges, [{ from: 'src_main', to: 'src_auth', label: 'calls' }]);
});

test('buildProjectDigestForAI deprioritizes test/generated noise files and caps oversized report sections', () => {
  const nodes = [
    { id: 'route_login', label: 'login', source_file: 'src/routes/auth.ts', community: 0, degree: 6 },
    { id: 'util_page', label: 'paginate', source_file: 'src/utils/pagination.ts', community: 0, degree: 4 },
    { id: 'test_auth', label: 'testLogin', source_file: 'src/routes/__tests__/auth.test.ts', community: 0, degree: 80 },
    { id: 'gen_types', label: 'Generated', source_file: 'src/api/schema.generated.ts', community: 0, degree: 90 },
  ];
  const hugeReport = {
    projectName: 'big-app',
    date: '2026-12-21',
    summaryLines: Array.from({ length: 20 }, (_, i) => `Summary line ${i}`),
    godNodes: [],
    communities: Array.from({ length: 30 }, (_, i) => ({
      cid: i,
      title: `Comm ${i}`,
      nodeCount: 50,
      sampleNodes: Array.from({ length: 25 }, (__, j) => `sym_${i}_${j}`),
    })),
    surprisingConnections: [],
    rawMarkdown: '',
  };

  const digest = buildProjectDigestForAI(
    { nodes, edges: [], legend: [], report: hugeReport },
    ['src/routes/auth.ts', 'src/utils/pagination.ts', 'src/routes/__tests__/auth.test.ts'],
    'low'
  );

  // Real route must outrank pagination (no false 'page' substring boost) AND outrank high-degree test/generated files
  assert.equal(digest.rankedFiles[0].file, 'src/routes/auth.ts');
  assert.equal(digest.rankedFiles[1].file, 'src/utils/pagination.ts');
  assert.ok(digest.summaryLines.length <= 6);
  assert.ok(digest.communities.length <= 12);
  assert.ok(digest.communities.every((c) => c.sampleNodes.length <= 6));
  assert.ok(JSON.stringify(digest).length <= 16_000);
});

test('buildProjectDigestForAI uses stratified sampling so peripheral domains and openapi.json survive god files', () => {
  const nodes = [
    ...Array.from({ length: 50 }, (_, i) => ({
      id: `core_${i}`,
      label: `coreFn_${i}`,
      source_file: `src/core/service_${i}.ts`,
      community: 0,
      degree: 120 - i,
    })),
    {
      id: 'bill_wh',
      label: 'handleWebhook',
      source_file: 'src/billing/webhooks/stripe.ts',
      community: 1,
      degree: 2,
    },
    {
      id: 'cron_job',
      label: 'runCleanup',
      source_file: 'src/cleanup/jobs/nightly.ts',
      community: 2,
      degree: 2,
    },
    {
      id: 'openapi_spec',
      label: 'openapi',
      source_file: 'api/openapi.json',
      community: 3,
      degree: 1,
    },
    {
      id: 'locale_fa',
      label: 'faLocale',
      source_file: 'src/locales/fa.json',
      community: 4,
      degree: 50,
    },
  ];

  const digest = buildProjectDigestForAI(
    {
      nodes,
      edges: [],
      legend: [],
      report: {
        projectName: 'enterprise',
        date: '2026-12-21',
        summaryLines: [],
        godNodes: [],
        communities: [],
        surprisingConnections: [],
        rawMarkdown: '',
      },
    },
    nodes.map((n) => n.source_file),
    'low'
  );

  const files = digest.rankedFiles.map((f) => f.file);
  assert.ok(files.includes('src/billing/webhooks/stripe.ts'), 'billing webhook must not be starved');
  assert.ok(files.includes('src/cleanup/jobs/nightly.ts'), 'cron job must not be starved');
  assert.ok(files.includes('api/openapi.json'), 'meaningful openapi.json must be retained');
  assert.ok(!files.includes('src/locales/fa.json'), 'locale json must stay excluded');
  assert.ok((digest.featureSeeds?.length ?? 0) >= 3);
  assert.equal(digest.coverageStats?.representedCommunities, 4);
});

test('extractFeatureSubgraph skips contains edges in BFS and prioritizes downstream execution chain', () => {
  const nodes = [
    { id: 'entry', label: 'postOrder', source_file: 'src/routes/orders.ts', community: 0, degree: 5 },
    // Many structural `contains` children that used to eat the BFS budget
    ...Array.from({ length: 30 }, (_, i) => ({
      id: `child_${i}`,
      label: `helperConst_${i}`,
      source_file: `src/routes/helpers_${i}.ts`,
      community: 0,
      degree: 1,
    })),
    // Real 3-hop downstream execution chain: entry -> service -> repo -> db
    { id: 'svc', label: 'createOrder', source_file: 'src/services/order.ts', community: 0, degree: 4 },
    { id: 'repo', label: 'saveOrder', source_file: 'src/repos/order.ts', community: 0, degree: 3 },
    { id: 'db', label: 'insertRow', source_file: 'src/db/client.ts', community: 0, degree: 2 },
  ];
  const edges = [
    ...Array.from({ length: 30 }, (_, i) => ({
      from: 'entry',
      to: `child_${i}`,
      label: 'contains',
    })),
    { from: 'entry', to: 'svc', label: 'calls' },
    { from: 'svc', to: 'repo', label: 'calls' },
    { from: 'repo', to: 'db', label: 'calls' },
  ];

  const sub = extractFeatureSubgraph(
    {
      nodes,
      edges,
      legend: [],
      report: {
        projectName: 'shop',
        date: '2026-12-21',
        summaryLines: [],
        godNodes: [],
        communities: [],
        surprisingConnections: [],
        rawMarkdown: '',
      },
    },
    {
      id: 'orders',
      title: 'ثبت سفارش',
      summary: 'ایجاد سفارش',
      category: 'سفارش‌ها',
      entryNodeId: 'entry',
      entryFile: 'src/routes/orders.ts',
      involvedNodeIds: ['entry'],
      involvedFiles: [],
      outcomeSummary: 'سفارش ذخیره شد',
    }
  );

  const ids = new Set(sub.nodes.map((n) => n.id));
  assert.ok(ids.has('svc'), 'service node must be reached');
  assert.ok(ids.has('repo'), 'repo node must be reached');
  assert.ok(ids.has('db'), 'db node at depth 3 must be reached without contains noise blocking it');
  assert.ok(!ids.has('child_0'), 'contains-only helper child must not eat BFS budget');
});
