import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnalysisCacheKey,
  buildWalkthroughCacheKey,
  computeProjectFingerprint,
  getCachedParsedGraph,
  setCachedParsedGraph,
} from './projectCache';

test('computeProjectFingerprint is deterministic across excludedPaths order and sensitive to changes', () => {
  const fpA = computeProjectFingerprint({
    projectFolderName: 'my-app',
    graphHtmlSize: 120_000,
    graphHtmlLastModified: 1700000000,
    graphReportSize: 8_400,
    graphReportLastModified: 1700000001,
    excludedPaths: ['vendor', 'dist', 'node_modules'],
  });
  const fpB = computeProjectFingerprint({
    projectFolderName: 'my-app',
    graphHtmlSize: 120_000,
    graphHtmlLastModified: 1700000000,
    graphReportSize: 8_400,
    graphReportLastModified: 1700000001,
    excludedPaths: ['node_modules', 'vendor', 'dist'],
  });
  const fpDifferentExclusions = computeProjectFingerprint({
    projectFolderName: 'my-app',
    graphHtmlSize: 120_000,
    graphHtmlLastModified: 1700000000,
    graphReportSize: 8_400,
    graphReportLastModified: 1700000001,
    excludedPaths: ['node_modules', 'dist'],
  });
  const fpDifferentSize = computeProjectFingerprint({
    projectFolderName: 'my-app',
    graphHtmlSize: 120_001,
    graphHtmlLastModified: 1700000000,
    graphReportSize: 8_400,
    graphReportLastModified: 1700000001,
    excludedPaths: ['vendor', 'dist', 'node_modules'],
  });

  assert.equal(fpA, fpB);
  assert.notEqual(fpA, fpDifferentExclusions);
  assert.notEqual(fpA, fpDifferentSize);
});

test('cache keys isolate providers, models, reasoning levels, and features', () => {
  const k1 = buildAnalysisCacheKey({
    fingerprint: 'p_abc',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    reasoningLevel: 'medium',
    hasSourceCode: true,
  });
  const k2 = buildAnalysisCacheKey({
    fingerprint: 'p_abc',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-4-hydrogen',
    reasoningLevel: 'medium',
    hasSourceCode: true,
  });
  const k3 = buildAnalysisCacheKey({
    fingerprint: 'p_abc',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    reasoningLevel: 'high',
    hasSourceCode: true,
  });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);

  const w1 = buildWalkthroughCacheKey({
    fingerprint: 'p_abc',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    reasoningLevel: 'medium',
    featureId: 'auth',
  });
  const w2 = buildWalkthroughCacheKey({
    fingerprint: 'p_abc',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    reasoningLevel: 'medium',
    featureId: 'billing',
  });
  assert.notEqual(w1, w2);
  assert.match(w1, /^v1-w2:walkthrough:/);
});

test('IndexedDB cache helpers degrade gracefully when indexedDB is unavailable', async () => {
  const result = await getCachedParsedGraph('p_nonexistent');
  assert.equal(result, null);
  await setCachedParsedGraph('p_nonexistent', {
    nodes: [],
    edges: [],
    legend: [],
    report: {
      projectName: 'test',
      date: '',
      summaryLines: [],
      godNodes: [],
      communities: [],
      surprisingConnections: [],
      rawMarkdown: '',
    },
  });
});
