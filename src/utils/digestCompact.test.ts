import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactDigestNodeIds,
  enforceDigestCharBudget,
  expandAnalysisNodeIds,
  formatCompactDigestForPrompt,
  shrinkProjectDigestForAI,
  type DigestLike,
} from './digestCompact';

function makeHugeDigest(): DigestLike {
  const rankedFiles = Array.from({ length: 80 }, (_, i) => ({
    file: `packages/monorepo/apps/web/src/features/domain_${i}/controllers/handler_${i}.ts`,
    score: 200 - i,
    symbols: Array.from({ length: 8 }, (__, j) => ({
      id: `packages_monorepo_apps_web_src_features_domain_${i}_controllers_handler_${i}_symbol_${j}`,
      label: `processDomain${i}Action${j}`,
      degree: 10 - j,
    })),
  }));

  const keyEdges = Array.from({ length: 180 }, (_, i) => ({
    from: rankedFiles[i % 80].symbols[0].id,
    to: rankedFiles[(i + 1) % 80].symbols[1].id,
    label: 'calls',
  }));

  return {
    projectName: 'huge-monorepo',
    totalNodes: 12000,
    totalEdges: 35000,
    totalSourceFilesIndexed: 3200,
    summaryLines: Array.from({ length: 20 }, (_, i) => `Architectural note ${i} ${'x'.repeat(60)}`),
    godNodes: Array.from({ length: 15 }, (_, i) => ({ label: `Hub${i}`, edges: 100 - i })),
    communities: Array.from({ length: 25 }, (_, i) => ({
      cid: i,
      title: `Domain ${i}`,
      nodeCount: 400,
      sampleNodes: Array.from({ length: 25 }, (__, j) => `veryLongSampleNodeName_${i}_${j}`),
    })),
    surprisingConnections: Array.from({ length: 12 }, (_, i) => `Conn ${i} ${'y'.repeat(40)}`),
    rankedFiles,
    keyEdges,
    sampleIndexedPaths: Array.from({ length: 120 }, (_, i) => `packages/app/src/file_${i}.ts`),
  };
}

test('enforceDigestCharBudget strictly caps serialized digest size while keeping top files', () => {
  const huge = makeHugeDigest();
  const beforeLen = JSON.stringify(huge).length;
  assert.ok(beforeLen > 40_000);

  const bounded = enforceDigestCharBudget(huge, 16_000);
  const afterLen = JSON.stringify(bounded).length;
  assert.ok(afterLen <= 16_000, `Expected <= 16000 chars, got ${afterLen}`);
  assert.equal(bounded.rankedFiles![0].file, huge.rankedFiles![0].file);
  assert.ok((bounded.rankedFiles?.length ?? 0) >= 12);
});

test('shrinkProjectDigestForAI significantly reduces digest payload on retry', () => {
  const huge = enforceDigestCharBudget(makeHugeDigest(), 28_000);
  const shrunk = shrinkProjectDigestForAI(huge, 0.55);

  const before = JSON.stringify(huge).length;
  const after = JSON.stringify(shrunk).length;
  assert.ok(after < before * 0.7, `Expected shrunk (${after}) < 70% of (${before})`);
  assert.ok((shrunk.rankedFiles?.length ?? 0) < (huge.rankedFiles?.length ?? 0));
});

test('compactDigestNodeIds shrinks long raw IDs and expandAnalysisNodeIds restores them cleanly', () => {
  const huge = enforceDigestCharBudget(makeHugeDigest(), 18_000);
  const { compactedDigest, aliasToNodeId } = compactDigestNodeIds(huge);

  const rawJsonLen = JSON.stringify(huge).length;
  const compactText = formatCompactDigestForPrompt(compactedDigest);
  assert.ok(compactText.length < rawJsonLen * 0.55, `Expected compact text (${compactText.length}) much smaller than JSON (${rawJsonLen})`);

  const firstRawId = huge.rankedFiles![0].symbols![0].id;
  const firstAlias = compactedDigest.rankedFiles![0].symbols![0].id;
  const secondRawId = huge.rankedFiles![0].symbols![1].id;
  const secondAlias = compactedDigest.rankedFiles![0].symbols![1].id;
  assert.match(firstAlias, /^n\d+$/);

  const expanded = expandAnalysisNodeIds(
    {
      projectTitle: 'test',
      features: [
        {
          id: 'feat-1',
          entryNodeId: firstAlias,
          involvedNodeIds: [firstAlias, secondAlias, 'unknown-id'],
        },
      ],
    },
    aliasToNodeId
  );

  const feat = expanded.features[0] as { entryNodeId: string; involvedNodeIds: string[] };
  assert.equal(feat.entryNodeId, firstRawId);
  assert.deepEqual(feat.involvedNodeIds, [firstRawId, secondRawId, 'unknown-id']);
});
