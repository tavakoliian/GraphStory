import test from 'node:test';
import assert from 'node:assert/strict';
import { collectFeatureSourceContext } from './projectFolderReader';
import type { GraphNode, ProjectFeature } from '../types/graphify';

test('collectFeatureSourceContext prioritizes entryFile and involvedFiles and enforces 6-file / 24k-char caps', () => {
  const sourceFiles = new Map<string, string>();
  const makeLines = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => `const ${prefix}_${i + 1} = "${'x'.repeat(35)}";`).join('\n');

  sourceFiles.set('src/entry.ts', makeLines('entry', 300));
  sourceFiles.set('src/involved1.ts', makeLines('inv1', 200));
  sourceFiles.set('src/involved2.ts', makeLines('inv2', 200));
  for (let i = 1; i <= 8; i++) {
    sourceFiles.set(`src/extra${i}.ts`, makeLines(`extra${i}`, 180));
  }

  const feature: ProjectFeature = {
    id: 'f1',
    title: 'مسیر ثبت‌نام',
    summary: 'بررسی',
    category: 'احراز هویت',
    entryNodeId: 'n1',
    entryFile: 'src/entry.ts',
    involvedNodeIds: ['n1', 'n2'],
    involvedFiles: ['src/involved1.ts', 'src/involved2.ts'],
    outcomeSummary: 'موفق',
  };

  const subgraphNodes: GraphNode[] = Array.from({ length: 8 }, (_, i) => ({
    id: `ext_${i + 1}`,
    label: `Extra${i + 1}`,
    source_file: `src/extra${i + 1}.ts`,
    community: 0,
    degree: 2,
  }));

  const collected = collectFeatureSourceContext(subgraphNodes, feature, sourceFiles);
  const keys = Object.keys(collected);

  assert.ok(keys.length <= 6, `Expected <= 6 files, got ${keys.length}`);
  assert.equal(keys[0], 'src/entry.ts');
  assert.ok(keys.includes('src/involved1.ts'));
  assert.ok(keys.includes('src/involved2.ts'));

  const totalChars = Object.values(collected).reduce((sum, text) => sum + text.length, 0);
  assert.ok(totalChars <= 24_000, `Expected <= 24000 chars, got ${totalChars}`);

  // Entry file capped at 220 lines
  const entryLines = collected['src/entry.ts'].split('\n');
  assert.ok(entryLines.length <= 220);
  assert.match(entryLines[0], /^1: /);
});

test('extractSymbolAnchoredLines centers on deep symbol declarations in large files', async () => {
  const { extractSymbolAnchoredLines, collectFeatureSourceContextAsync } = await import(
    './projectFolderReader'
  );

  const lines = Array.from({ length: 1000 }, (_, i) =>
    i === 0
      ? `import { db } from './db';`
      : i === 719
        ? `export async function handleCheckoutPayment(orderId: string) {`
        : i === 720
          ? `  return db.orders.charge(orderId);`
          : `const filler_${i + 1} = ${i + 1};`
  );
  const content = lines.join('\n');

  const slice = extractSymbolAnchoredLines(content, ['handleCheckoutPayment'], 80);
  assert.match(slice, /^1: import \{ db \}/);
  assert.match(slice, /omitted/);
  assert.match(slice, /720: export async function handleCheckoutPayment/);

  // Lazy File handle loading only reads requested files and caches them in sourceFiles
  const sourceFiles = new Map<string, string>();
  const handles = new Map<string, File>();
  let extraReadCount = 0;
  handles.set('src/checkout.ts', {
    text: async () => content,
  } as unknown as File);
  handles.set('src/unused.ts', {
    text: async () => {
      extraReadCount += 1;
      return 'unused';
    },
  } as unknown as File);

  const ctx = await collectFeatureSourceContextAsync(
    [{ id: 'n1', label: 'handleCheckoutPayment', source_file: 'src/checkout.ts', community: 0 }],
    {
      id: 'checkout',
      title: 'پرداخت',
      summary: '',
      category: 'پرداخت',
      entryNodeId: 'n1',
      entryFile: 'src/checkout.ts',
      involvedNodeIds: ['n1'],
      involvedFiles: [],
      outcomeSummary: '',
    },
    sourceFiles,
    handles,
    { maxFiles: 3, maxTotalChars: 12_000 }
  );

  assert.equal(extraReadCount, 0);
  assert.equal(sourceFiles.has('src/checkout.ts'), true);
  assert.equal(sourceFiles.has('src/unused.ts'), false);
  assert.match(ctx['src/checkout.ts'], /720: export async function handleCheckoutPayment/);
});
