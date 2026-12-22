import test from 'node:test';
import assert from 'node:assert/strict';
import type { ParsedGraph } from '../types/graphify';
import { buildArchitectureLayers } from './architectureMap';

function makeGraph(nodes: ParsedGraph['nodes'], edges: ParsedGraph['edges']): ParsedGraph {
  return {
    nodes,
    edges,
    legend: [],
    report: {
      projectName: 'sample',
      date: '',
      summaryLines: [],
      godNodes: [],
      communities: [],
      surprisingConnections: [],
      rawMarkdown: '',
    },
  };
}

test('buildArchitectureLayers groups real graph nodes into ordered layers and counts cross-layer flows', () => {
  const graph = makeGraph(
    [
      { id: 'n-ui', label: 'CheckoutForm', source_file: 'src/components/CheckoutForm.tsx', community: 0 },
      { id: 'n-api', label: 'createOrderHandler', source_file: 'src/routes/orders.ts', community: 1 },
      { id: 'n-val', label: 'validateOrderSchema', source_file: 'src/validators/order.ts', community: 1 },
      { id: 'n-db', label: 'orderRepository', source_file: 'src/db/orderRepo.ts', community: 2 },
      { id: 'n-ext', label: 'stripeClient', source_file: 'src/integrations/stripe.ts', community: 3 },
      { id: 'n-ignored', label: 'reactDom', source_file: 'node_modules/react-dom/index.js', community: 9 },
    ],
    [
      { from: 'n-ui', to: 'n-api', label: 'calls' },
      { from: 'n-api', to: 'n-val', label: 'calls' },
      { from: 'n-api', to: 'n-db', label: 'calls' },
      { from: 'n-api', to: 'n-ext', label: 'calls' },
      { from: 'n-ui', to: 'n-ignored', label: 'imports_from' },
      { from: 'n-api', to: 'n-api', label: 'contains' },
    ]
  );

  const result = buildArchitectureLayers(graph);
  assert.deepEqual(
    result.layers.map((l) => l.kind),
    ['ui', 'api', 'validation', 'db', 'external']
  );
  assert.equal(result.totalFiles, 5);
  assert.equal(result.totalCrossLayerEdges, 4);

  const apiLayer = result.layers.find((l) => l.kind === 'api')!;
  assert.equal(apiLayer.fileCount, 1);
  assert.equal(apiLayer.outgoingEdges.length, 3);
  assert.ok(apiLayer.sampleFiles.includes('src/routes/orders.ts'));
});

test('buildArchitectureLayers returns empty layers when graph only contains ignored files', () => {
  const graph = makeGraph(
    [{ id: 'nm', label: 'pkg', source_file: 'node_modules/foo/bar.js', community: 0 }],
    []
  );
  const result = buildArchitectureLayers(graph);
  assert.equal(result.layers.length, 0);
  assert.equal(result.totalFiles, 0);
  assert.equal(result.totalCrossLayerEdges, 0);
});
