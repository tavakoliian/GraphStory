import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  InMemoryJobStore,
  buildMapChunkPrompt,
  buildReducePromptFromChunks,
  runWithConcurrency,
  shouldUseMapReduceForDigest,
  splitDigestIntoChunks,
} from './serverJobs';
import { inflateGzipBufferSafe } from './serverHelpers';
import type { DigestLike } from './src/utils/digestCompact';

function makeLargeDigest(fileCount: number): DigestLike {
  const rankedFiles = Array.from({ length: fileCount }, (_, i) => ({
    file: `src/modules/feature_${i}/service_${i}.ts`,
    score: 100 - i,
    symbols: [
      { id: `n${i * 2 + 1}`, label: `handler_${i}`, degree: 10 },
      { id: `n${i * 2 + 2}`, label: `repo_${i}`, degree: 6 },
    ],
  }));
  const keyEdges = Array.from({ length: fileCount }, (_, i) => ({
    from: `n${i * 2 + 1}`,
    to: `n${((i + 1) % fileCount) * 2 + 2}`,
    label: 'calls',
  }));
  return {
    projectName: 'huge-monorepo',
    totalNodes: fileCount * 20,
    totalEdges: fileCount * 40,
    totalSourceFilesIndexed: fileCount * 5,
    summaryLines: ['A large modular monorepo with services and API layers.'],
    godNodes: [{ label: 'AppRouter', edges: 120 }],
    communities: [{ cid: 0, title: 'Core', nodeCount: 100, sampleNodes: ['AppRouter'] }],
    surprisingConnections: ['payments -> audit'],
    rankedFiles,
    keyEdges,
    sampleIndexedPaths: rankedFiles.map((f) => f.file),
  };
}

test('InMemoryJobStore manages lifecycle, monotonic progress, cancellation, and pruning', () => {
  const store = new InMemoryJobStore({ ttlMs: 60_000, maxJobs: 2 });
  const baseProgress = {
    phase: 'connecting' as const,
    percent: 10,
    streamedChars: 0,
    hasTitle: false,
    hasSummary: false,
    hasStory: false,
    hasChapters: false,
    hasFeatures: false,
    discoveredFeaturesCount: 0,
    discoveredFeatureTitles: [],
  };

  const j1 = store.createJob({
    mode: 'map-reduce',
    totalChunks: 3,
    provider: 'openai',
    model: 'gpt-4o',
    initialProgress: baseProgress,
  });
  store.updateJob(j1.jobId, {
    status: 'running',
    progress: { ...baseProgress, percent: 55 },
  });
  // Lower percent must not regress monotonically
  store.updateJob(j1.jobId, {
    progress: { ...baseProgress, percent: 20 },
  });
  assert.equal(store.getJob(j1.jobId)?.progress.percent, 55);

  assert.equal(store.cancelJob(j1.jobId), true);
  assert.equal(store.getJob(j1.jobId)?.status, 'cancelled');
  assert.equal(store.getJob(j1.jobId)?.aborted, true);

  const j2 = store.createJob({
    mode: 'direct',
    totalChunks: 1,
    provider: 'gemini',
    model: 'gemini-4-hydrogen',
    initialProgress: baseProgress,
  });
  const j3 = store.createJob({
    mode: 'direct',
    totalChunks: 1,
    provider: 'gemini',
    model: 'gemini-4-hydrogen',
    initialProgress: baseProgress,
  });
  assert.ok(store.getJob(j2.jobId));
  assert.ok(store.getJob(j3.jobId));
  // Exceeding maxJobs prunes oldest job (j1)
  assert.equal(store.getJob(j1.jobId), null);
});

test('Map-Reduce chunking splits large digests cleanly with induced edges and builds prompts', () => {
  const small = makeLargeDigest(12);
  assert.equal(shouldUseMapReduceForDigest(small, 'low'), false);

  const large = makeLargeDigest(90);
  assert.equal(shouldUseMapReduceForDigest(large, 'high'), true);

  const chunks = splitDigestIntoChunks(large, { maxFilesPerChunk: 24, maxChunks: 4 });
  assert.ok(chunks.length >= 3 && chunks.length <= 4);
  const coveredFiles = chunks.reduce((sum, c) => sum + c.rankedFiles.length, 0);
  assert.equal(coveredFiles, 90);
  assert.ok(chunks[0].keyEdges.length > 0);
  assert.equal(chunks[0].total, chunks.length);

  const mapPrompt = buildMapChunkPrompt('huge-monorepo', chunks[0]);
  assert.match(mapPrompt, /RANKED_FILES/);
  assert.match(mapPrompt, /huge-monorepo/);

  const reducePrompt = buildReducePromptFromChunks({
    planTitle: 'پلن عمیق',
    planLevelLabel: 'High',
    planSystemHint: 'عمیق',
    storyWordRange: '250-340',
    chaptersRange: '4-6',
    featuresRange: '8-12',
    hasSourceCode: true,
    compactedDigest: large,
    chunkSummaries: [
      {
        chunkIndex: 0,
        moduleSummary: 'مدیریت کاربران',
        candidateFeatures: [
          {
            title: 'ورود',
            summary: 'احراز هویت',
            category: 'امنیت',
            entryNodeId: 'n1',
            entryFile: 'src/modules/feature_0/service_0.ts',
            involvedNodeIds: ['n1', 'n2'],
            involvedFiles: ['src/modules/feature_0/service_0.ts'],
          },
        ],
      },
    ],
  });
  assert.match(reducePrompt, /MAP RESULTS/);
  assert.match(reducePrompt, /مدیریت کاربران/);
});

test('runWithConcurrency preserves result order and limits parallel workers', async () => {
  let active = 0;
  let peak = 0;
  const results = await runWithConcurrency([10, 20, 30, 40, 50], 2, async (n) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 8));
    active -= 1;
    return n * 2;
  });
  assert.deepEqual(results, [20, 40, 60, 80, 100]);
  assert.ok(peak <= 2);
});

test('inflateGzipBufferSafe inflates valid payloads and rejects corrupt or oversized bodies', async () => {
  const original = JSON.stringify({ hello: 'world', items: Array(200).fill('graphify') });
  const compressed = zlib.gzipSync(Buffer.from(original, 'utf-8'));

  const inflated = await inflateGzipBufferSafe(compressed, 1024 * 1024);
  assert.equal(inflated.toString('utf-8'), original);

  await assert.rejects(
    () => inflateGzipBufferSafe(compressed, 64),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 413
  );

  await assert.rejects(
    () => inflateGzipBufferSafe(Buffer.from('not-a-valid-gzip'), 1024),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 400
  );
});

test('compacting node IDs before enforcing char budget keeps large digests eligible for Map-Reduce', async () => {
  const { compactDigestNodeIds, enforceDigestCharBudget } = await import(
    './src/utils/digestCompact'
  );
  const rankedFiles = Array.from({ length: 75 }, (_, i) => ({
    file: `src/services/domain_${i % 6}/controller_handler_${i}.ts`,
    score: 100 - i,
    symbols: Array.from({ length: 5 }, (_, s) => ({
      id: `src_services_domain_${i % 6}_controller_handler_${i}_sym_${s}`,
      label: `processDomainOperation_${i}_${s}`,
      degree: 10 - s,
    })),
  }));
  const digest: DigestLike = {
    projectName: 'real-large-monorepo',
    totalNodes: 4500,
    totalEdges: 9200,
    totalSourceFilesIndexed: 1400,
    summaryLines: ['Large multi-domain monorepo.'],
    rankedFiles,
    keyEdges: Array.from({ length: 120 }, (_, i) => ({
      from: rankedFiles[i % 75].symbols[0].id,
      to: rankedFiles[(i + 1) % 75].symbols[1].id,
      label: 'calls',
    })),
    sampleIndexedPaths: rankedFiles.map((f) => f.file),
  };

  const { compactedDigest } = compactDigestNodeIds(digest);
  const bounded = enforceDigestCharBudget(compactedDigest, 42_000);
  assert.equal(bounded.rankedFiles?.length, 75);
  assert.equal(shouldUseMapReduceForDigest(bounded, 'high'), true);
});

test('splitDigestIntoChunks keeps community clusters and their feature seeds together with intra-chunk edges first', () => {
  const digest: DigestLike = {
    projectName: 'clustered-monorepo',
    rankedFiles: [
      ...Array.from({ length: 10 }, (_, i) => ({
        file: `src/auth/file_${i}.ts`,
        community: 1,
        domain: 'auth',
        symbols: [{ id: `a${i}`, label: `auth_${i}`, degree: 5 }],
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        file: `src/billing/file_${i}.ts`,
        community: 2,
        domain: 'billing',
        symbols: [{ id: `b${i}`, label: `bill_${i}`, degree: 5 }],
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        file: `src/reports/file_${i}.ts`,
        community: 3,
        domain: 'reports',
        symbols: [{ id: `r${i}`, label: `rep_${i}`, degree: 5 }],
      })),
    ],
    keyEdges: [
      { from: 'a0', to: 'b0', label: 'imports' }, // cross-chunk
      { from: 'a0', to: 'a1', label: 'calls' }, // intra-chunk
    ],
    featureSeeds: [
      {
        id: 's1',
        kind: 'api',
        domain: 'auth',
        entryNodeId: 'a0',
        entryFile: 'src/auth/file_0.ts',
        label: 'auth_0',
      },
      {
        id: 's2',
        kind: 'webhook',
        domain: 'billing',
        entryNodeId: 'b0',
        entryFile: 'src/billing/file_0.ts',
        label: 'bill_0',
      },
    ],
  };

  const chunks = splitDigestIntoChunks(digest, { maxFilesPerChunk: 12, maxChunks: 3 });
  assert.equal(chunks.length, 3);
  const authChunk = chunks.find((c) => c.rankedFiles.some((f) => f.file === 'src/auth/file_0.ts'));
  assert.ok(authChunk);
  assert.equal(authChunk.rankedFiles.every((f) => f.community === 1), true);
  assert.equal(authChunk.featureSeeds.length, 1);
  assert.equal(authChunk.featureSeeds[0].entryFile, 'src/auth/file_0.ts');
  // Intra-chunk edge must come BEFORE cross-chunk edge
  assert.equal(authChunk.keyEdges[0].to, 'a1');
});

