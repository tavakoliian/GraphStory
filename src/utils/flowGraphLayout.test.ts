import test from 'node:test';
import assert from 'node:assert/strict';
import type { FeatureWalkthrough, WalkthroughStep } from '../types/graphify';
import {
  computeFitTransform,
  computeFocusPanForNode,
  computeWalkthroughFlowLayout,
  estimateEdgeLabelWidth,
  inferStepLayerKind,
  makeStepConnectorPath,
  translateEdgeLabelToPersian,
  type PositionedFlowNode,
} from './flowGraphLayout';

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
  // Tight height without excess empty space underneath
  assert.ok(layout.height <= 260, `Expected compact single-row height <= 260, got ${layout.height}`);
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
    title: 'گام اول',
    label: 'A',
    layerKind: 'logic',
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
    title: 'گام دوم',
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

test('computeWalkthroughFlowLayout switches to branching DAG for explicit forks and error paths with zero overlap', () => {
  const steps: WalkthroughStep[] = [
    { ...makeStep(0, 'entry'), phase: 'entry', title: 'دریافت درخواست', layerKind: 'api' },
    {
      ...makeStep(1, 'validate'),
      fromNodeId: 'entry',
      phase: 'execution',
      title: 'بررسی ورودی',
      layerKind: 'validation',
      edgeLabel: 'اعتبارسنجی فرم',
      edgeKind: 'sequential',
    },
    {
      ...makeStep(2, 'save-db'),
      fromNodeId: 'validate',
      phase: 'execution',
      title: 'ذخیره سفارش',
      layerKind: 'db',
      edgeLabel: 'در صورت معتبر بودن',
      edgeKind: 'branch',
    },
    {
      ...makeStep(3, 'handle-err'),
      fromNodeId: 'validate',
      phase: 'execution',
      title: 'بازگشت خطای اعتبارسنجی',
      layerKind: 'api',
      edgeLabel: 'در صورت نامعتبر بودن',
      edgeKind: 'error',
    },
    {
      ...makeStep(4, 'done'),
      fromNodeId: 'save-db',
      phase: 'completion',
      title: 'ارسال پاسخ موفق',
      layerKind: 'api',
      edgeLabel: 'بازگشت نتیجه نهایی',
      edgeKind: 'return',
    },
  ];

  const layout = computeWalkthroughFlowLayout(
    {
      featureId: 'order',
      featureTitle: 'ثبت سفارش',
      entryPointSummary: 'شروع',
      completionSummary: 'پایان',
      fullAudioScript: 'داستان',
      steps,
      subgraphNodes: steps.map((s) => ({ id: s.nodeId, label: s.symbolName, community: 0 })),
      subgraphEdges: [],
    },
    { showContextNodes: false }
  );

  assert.equal(layout.hasBranching, true);
  assert.equal(layout.totalRows, 4);

  const saveNode = layout.nodes.find((n) => n.originalNodeId === 'save-db')!;
  const errNode = layout.nodes.find((n) => n.originalNodeId === 'handle-err')!;
  assert.equal(saveNode.row, errNode.row);
  assert.equal(saveNode.y, errNode.y);
  assert.ok(saveNode.x > errNode.x); // RTL: first sibling on the right

  const errorEdge = layout.spineEdges.find((e) => e.toRenderId === errNode.renderId)!;
  assert.equal(errorEdge.edgeKind, 'error');
  assert.equal(errorEdge.fromRenderId, 'step-1');
  assert.equal(errorEdge.label, 'در صورت نامعتبر بودن');

  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      assert.equal(boxesOverlap(layout.nodes[i], layout.nodes[j]), false);
    }
  }
});

test('translateEdgeLabelToPersian never leaks raw English calls and preserves Persian text', () => {
  assert.equal(translateEdgeLabelToPersian('calls', 'db', 'sequential'), 'خواندن / ذخیره داده');
  assert.equal(translateEdgeLabelToPersian('calls', 'validation', 'sequential'), 'بررسی و اعتبارسنجی');
  assert.equal(translateEdgeLabelToPersian('calls', 'logic', 'error'), 'مسیر خطا / جایگزین');
  assert.equal(translateEdgeLabelToPersian('calls', 'logic', 'parallel'), 'اجرای موازی');
  assert.equal(translateEdgeLabelToPersian('imports_from', 'logic', 'sequential'), 'استفاده از ماژول');
  assert.equal(translateEdgeLabelToPersian('ذخیره کاربر در دیتابیس', 'db', 'sequential'), 'ذخیره کاربر در دیتابیس');
});

test('inferStepLayerKind detects layer from explicit metadata or path/symbol hints', () => {
  assert.equal(inferStepLayerKind({ layerKind: 'cache', filePath: 'src/app.tsx' }), 'cache');
  assert.equal(inferStepLayerKind({ filePath: 'src/components/LoginModal.tsx' }), 'ui');
  assert.equal(inferStepLayerKind({ filePath: 'src/db/userRepository.ts' }), 'db');
  assert.equal(inferStepLayerKind({ filePath: 'src/middleware/authGuard.ts' }), 'validation');
  assert.equal(inferStepLayerKind({ filePath: 'src/services/stripeClient.ts' }), 'external');
  assert.equal(inferStepLayerKind({ filePath: 'src/routes/orders.ts' }), 'api');
  assert.equal(inferStepLayerKind({ filePath: 'src/utils/calcTotal.ts' }), 'logic');
});

test('computeWalkthroughFlowLayout skips middle-row context nodes when totalRows >= 3 and attaches Persian reasons', () => {
  const steps = Array.from({ length: 9 }, (_, i) => makeStep(i, `n-${i}`));
  const layout = computeWalkthroughFlowLayout(
    {
      featureId: 'big',
      featureTitle: 'جریان بزرگ',
      entryPointSummary: 'شروع',
      completionSummary: 'پایان',
      fullAudioScript: 'داستان',
      steps,
      subgraphNodes: [
        ...steps.map((s) => ({ id: s.nodeId, label: s.symbolName, community: 0 })),
        { id: 'ctx-mid', label: 'midHelper', community: 0, degree: 50 },
        { id: 'ctx-top', label: 'topHelper', community: 0, degree: 5 },
      ],
      subgraphEdges: [
        { from: 'ctx-mid', to: 'n-5', label: 'calls' }, // row 1 (middle row of 3)
        { from: 'ctx-top', to: 'n-0', label: 'calls' }, // row 0 (outer row)
      ],
    },
    { showContextNodes: true }
  );

  assert.equal(layout.totalRows, 3);
  const ctxIds = layout.nodes.filter((n) => n.isContext).map((n) => n.originalNodeId);
  assert.deepEqual(ctxIds, ['ctx-top']);
  const topCtx = layout.nodes.find((n) => n.originalNodeId === 'ctx-top')!;
  assert.equal(topCtx.linkedStepIndex, 0);
  assert.match(topCtx.contextReason ?? '', /گام 1/);
});

test('estimateEdgeLabelWidth, computeFitTransform, and computeFocusPanForNode return bounded geometry', () => {
  assert.ok(estimateEdgeLabelWidth('اعتبارسنجی فرم') >= 90);
  assert.ok(estimateEdgeLabelWidth('متن بسیار طولانی برای تست حداکثر عرض برچسب روی یال گراف') <= 188);

  const fit = computeFitTransform(1000, 600, 0.9);
  assert.equal(fit.zoom, 0.9);
  assert.equal(fit.pan.x, 50);
  assert.equal(fit.pan.y, 30);

  const sampleNode: PositionedFlowNode = {
    renderId: 's0',
    originalNodeId: 'n0',
    title: 'تست',
    label: 'testFn',
    layerKind: 'logic',
    x: 200,
    y: 150,
    width: 228,
    height: 98,
    stepIndex: 0,
    phase: 'entry',
    row: 0,
    col: 0,
    isContext: false,
  };
  const pan = computeFocusPanForNode(sampleNode, 1000, 600, 1.5);
  assert.deepEqual(pan, { x: 200, y: 75 });
});
