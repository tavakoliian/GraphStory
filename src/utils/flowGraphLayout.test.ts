import test from 'node:test';
import assert from 'node:assert/strict';
import type { FeatureWalkthrough, WalkthroughStep } from '../types/graphify';
import { computeWalkthroughFlowLayout, makeStepConnectorPath, type PositionedFlowNode } from './flowGraphLayout';

function makeStep(idx: number, nodeId = `node-${idx}`): WalkthroughStep {
  return {
    stepIndex: idx + 1,
    phase: idx === 0 ? 'entry' : idx >= 5 ? 'completion' : 'execution',
    title: `گام ${idx + 1}`,
    nodeId,
    filePath: `src/step${idx + 1}.ts`,
    symbolName: `fn${idx + 1}`,
    startLine: 1,
    endLine: 5,
    codeSnippet: 'return true;',
    lineExplanations: [],
    narration: 'توضیح',
  };
}

function boxesOverlap(a: PositionedFlowNode, b: PositionedFlowNode): boolean {
  const aLeft = a.x - a.width / 2;
  const aRight = a.x + a.width / 2;
  const aTop = a.y - a.height / 2;
  const aBottom = a.y + a.height / 2;

  const bLeft = b.x - b.width / 2;
  const bRight = b.x + b.width / 2;
  const bTop = b.y - b.height / 2;
  const bBottom = b.y + b.height / 2;

  return aLeft < bRight && aRight > bLeft && aTop < bBottom && aBottom > bTop;
}

test('computeWalkthroughFlowLayout orders <=4 steps on a single RTL straight row with zero overlap', () => {
  const walkthrough: FeatureWalkthrough = {
    featureId: 'auth',
    featureTitle: 'احراز هویت',
    entryPointSummary: 'شروع',
    completionSummary: 'پایان',
    fullAudioScript: 'داستان',
    steps: [makeStep(0), makeStep(1), makeStep(2), makeStep(3)],
    subgraphNodes: [],
    subgraphEdges: [],
  };

  const layout = computeWalkthroughFlowLayout(walkthrough);
  const primaries = layout.nodes.filter((n) => !n.isContext);
  assert.equal(primaries.length, 4);
  assert.equal(layout.totalRows, 1);

  // Strict RTL sequence: Step 1 is furthest right, Step 4 is furthest left, same baseline Y
  assert.ok(primaries[0].x > primaries[1].x);
  assert.ok(primaries[1].x > primaries[2].x);
  assert.ok(primaries[2].x > primaries[3].x);
  assert.equal(new Set(primaries.map((p) => p.y)).size, 1);
});

test('computeWalkthroughFlowLayout creates serpentine S-flow for 6 steps with duplicate nodeIds preserved and zero overlaps', () => {
  // Intentionally reuse 'node-shared' across step 1 and step 2
  const steps = [
    makeStep(0, 'node-0'),
    makeStep(1, 'node-shared'),
    makeStep(2, 'node-shared'),
    makeStep(3, 'node-3'),
    makeStep(4, 'node-4'),
    makeStep(5, 'node-5'),
  ];

  const contextNodes = Array.from({ length: 10 }, (_, i) => ({
    id: `ctx-${i}`,
    label: `helper_${i}`,
    community: 0,
    source_file: `src/helper${i}.ts`,
  }));

  const contextEdges = contextNodes.map((cn, i) => ({
    from: cn.id,
    to: i % 2 === 0 ? 'node-shared' : 'node-3',
    label: 'calls',
  }));

  const walkthrough: FeatureWalkthrough = {
    featureId: 'checkout',
    featureTitle: 'پرداخت',
    entryPointSummary: 'شروع',
    completionSummary: 'پایان',
    fullAudioScript: 'داستان',
    steps,
    subgraphNodes: [
      ...steps.map((s) => ({ id: s.nodeId, label: s.symbolName, community: 0 })),
      ...contextNodes,
    ],
    subgraphEdges: contextEdges,
  };

  const layout = computeWalkthroughFlowLayout(walkthrough, { showContextNodes: true });
  const primaries = layout.nodes.filter((n) => !n.isContext);

  assert.equal(primaries.length, 6);
  assert.equal(layout.totalRows, 2);
  assert.equal(layout.colsPerRow, 3);
  assert.equal(layout.spineEdges.length, 5);

  // Row 0 flows Right -> Left (0, 1, 2)
  assert.ok(primaries[0].x > primaries[1].x);
  assert.ok(primaries[1].x > primaries[2].x);
  // Step 4 (index 3) drops straight below Step 3 (index 2)
  assert.equal(primaries[3].x, primaries[2].x);
  assert.ok(primaries[3].y > primaries[2].y);
  // Row 1 flows Left -> Right (3, 4, 5)
  assert.ok(primaries[4].x > primaries[3].x);
  assert.ok(primaries[5].x > primaries[4].x);

  // Zero overlapping boxes across ALL primary + context nodes
  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      assert.equal(
        boxesOverlap(layout.nodes[i], layout.nodes[j]),
        false,
        `Nodes ${layout.nodes[i].renderId} and ${layout.nodes[j].renderId} overlap!`
      );
    }
  }
});

test('makeStepConnectorPath routes horizontal and vertical card-border connectors cleanly', () => {
  const a: PositionedFlowNode = {
    renderId: 'step-0',
    originalNodeId: 'n0',
    label: 'A',
    x: 400,
    y: 100,
    width: 192,
    height: 74,
    stepIndex: 0,
    phase: 'entry',
    row: 0,
    col: 1,
    isContext: false,
  };
  const b: PositionedFlowNode = {
    ...a,
    renderId: 'step-1',
    originalNodeId: 'n1',
    x: 136,
    col: 0,
    stepIndex: 1,
  };

  const horiz = makeStepConnectorPath(a, b);
  assert.match(horiz.d, /^M \d+ 100 L \d+ 100$/);
  assert.equal(horiz.labelX, 269);

  const c: PositionedFlowNode = {
    ...b,
    renderId: 'step-2',
    originalNodeId: 'n2',
    y: 266,
    row: 1,
    stepIndex: 2,
  };
  const vert = makeStepConnectorPath(b, c);
  assert.match(vert.d, /^M 136 \d+ L 136 \d+$/);
  assert.equal(vert.labelX, 136);
});
