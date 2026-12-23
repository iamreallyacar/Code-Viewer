import { describe, expect, it } from 'vitest';
import { computeLensLayout } from '../src/layout';
import {
  applyNoiseSuppression,
  computeBlastRadius,
  getContractsBlastRadiusSubgraph,
  getDataEntities,
  getDataLifecycleSubgraph,
  getExecutionEntryPoints,
  getExecutionFlowSubgraph,
  getRuleDensityTier,
  getVerificationSummary,
  isNoiseNode,
  searchNodes,
} from '../src/lenses';
import type { GraphNode, StrataGraph } from '../src/types';

function makeNode(
  id: string,
  name: string,
  abstractionLevel: GraphNode['abstractionLevel'],
  kind: string,
  parentId: string | null,
): GraphNode {
  return {
    id,
    name,
    abstractionLevel,
    kind,
    parentId,
    contract: {},
    sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
    metrics: { fanIn: 0, fanOut: 0, branchDensity: 0, testTouchCount: 0 },
    sourceRefs: [],
  };
}

const fullStackGraph: StrataGraph = {
  schemaVersion: '1.0.0',
  repoName: 'shop',
  rootId: 'l1:system:root',
  nodes: [
    makeNode('l1:system:root', 'shop', 'L1', 'system', null),
    makeNode('l1:ext:stripe', 'Stripe', 'L1', 'external_service', null),
    makeNode('l4:ui:checkout', '/checkout', 'L4', 'ui_route', 'l3:cap:checkout'),
    makeNode('l4:ui:catalog', '/catalog', 'L4', 'ui_route', 'l3:cap:catalog'),
    makeNode('l4:api:checkout', 'POST /api/checkout', 'L4', 'api_endpoint', 'l3:cap:checkout'),
    makeNode('l4:api:products', 'GET /api/products', 'L4', 'api_endpoint', 'l3:cap:catalog'),
    makeNode('l4:svc:payment', 'PaymentService', 'L4', 'service', 'l3:cap:checkout'),
    makeNode('l4:db:order', 'Order', 'L4', 'db_entity', 'l3:cap:checkout'),
    makeNode('l4:db:product', 'Product', 'L4', 'db_entity', 'l3:cap:catalog'),
  ],
  edges: [
    { id: 'e1', source: 'l4:ui:checkout', target: 'l4:api:checkout', kind: 'CALLS_HTTP', label: 'POST /api/checkout' },
    { id: 'e2', source: 'l4:api:checkout', target: 'l4:svc:payment', kind: 'CALLS_INTERNAL' },
    { id: 'e3', source: 'l4:svc:payment', target: 'l4:db:order', kind: 'WRITES_ENTITY', label: 'create' },
    { id: 'e4', source: 'l4:svc:payment', target: 'l1:ext:stripe', kind: 'CALLS_EXTERNAL', label: 'stripe' },
    { id: 'e5', source: 'l4:ui:catalog', target: 'l4:api:products', kind: 'CALLS_HTTP', label: 'GET /api/products' },
    { id: 'e6', source: 'l4:api:products', target: 'l4:db:product', kind: 'READS_ENTITY', label: 'findMany' },
    { id: 'e7', source: 'l4:api:checkout', target: 'l4:db:order', kind: 'MUTATES_STATE', label: 'status' },
  ],
  diagnostics: [],
};

describe('Execution Flow & Data Lifecycle Lenses', () => {
  it('traces left-to-right execution flow from a selected entry point and excludes unrelated branches', async () => {
    const entryPoints = getExecutionEntryPoints(fullStackGraph);
    expect(entryPoints.map((n) => n.id)).toEqual([
      'l4:api:checkout',
      'l4:api:products',
      'l4:ui:catalog',
      'l4:ui:checkout',
    ]);

    const flow = getExecutionFlowSubgraph(fullStackGraph, 'l4:ui:checkout');
    expect(flow.direction).toBe('RIGHT');
    expect(flow.activeAnchorId).toBe('l4:ui:checkout');
    expect(flow.nodes.map((n) => n.id)).toEqual([
      'l1:ext:stripe',
      'l4:api:checkout',
      'l4:db:order',
      'l4:svc:payment',
      'l4:ui:checkout',
    ]);
    expect(flow.edges.map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4', 'e7']);

    const layout1 = await computeLensLayout(fullStackGraph, {
      lens: 'execution_flow',
      scopeParentId: null,
      flowAnchorId: 'l4:ui:checkout',
    });
    const layout2 = await computeLensLayout(fullStackGraph, {
      lens: 'execution_flow',
      scopeParentId: null,
      flowAnchorId: 'l4:ui:checkout',
    });

    expect(layout1).toEqual(layout2);
    const uiNode = layout1.nodes.find((n) => n.node.id === 'l4:ui:checkout')!;
    const dbNode = layout1.nodes.find((n) => n.node.id === 'l4:db:order')!;
    expect(dbNode.x).toBeGreaterThan(uiNode.x);
  });

  it('handles cyclic execution flow graphs without infinite recursion', () => {
    const cyclicGraph: StrataGraph = {
      ...fullStackGraph,
      edges: [
        { id: 'c1', source: 'l4:api:checkout', target: 'l4:svc:payment', kind: 'CALLS_INTERNAL' },
        { id: 'c2', source: 'l4:svc:payment', target: 'l4:api:checkout', kind: 'CALLS_INTERNAL' },
      ],
    };

    const flow = getExecutionFlowSubgraph(cyclicGraph, 'l4:api:checkout');
    expect(flow.nodes.map((n) => n.id)).toEqual(['l4:api:checkout', 'l4:svc:payment']);
    expect(flow.edges.map((e) => e.id)).toEqual(['c1', 'c2']);
  });

  it('projects entity-centric Data Lifecycle graph for all entities and single-entity filters', async () => {
    const entities = getDataEntities(fullStackGraph);
    expect(entities.map((e) => e.id)).toEqual(['l4:db:order', 'l4:db:product']);

    const allData = getDataLifecycleSubgraph(fullStackGraph, null);
    expect(allData.direction).toBe('RIGHT');
    expect(allData.nodes.map((n) => n.id)).toEqual([
      'l4:api:checkout',
      'l4:api:products',
      'l4:db:order',
      'l4:db:product',
      'l4:svc:payment',
    ]);
    expect(allData.edges.map((e) => e.id)).toEqual(['e3', 'e6', 'e7']);

    const orderOnly = getDataLifecycleSubgraph(fullStackGraph, 'l4:db:order');
    expect(orderOnly.activeAnchorId).toBe('l4:db:order');
    expect(orderOnly.nodes.map((n) => n.id)).toEqual([
      'l4:api:checkout',
      'l4:db:order',
      'l4:svc:payment',
    ]);
    expect(orderOnly.edges.map((e) => e.id)).toEqual(['e3', 'e7']);

    const layout1 = await computeLensLayout(fullStackGraph, {
      lens: 'data_lifecycle',
      scopeParentId: null,
      entityFilterId: 'l4:db:order',
    });
    const layout2 = await computeLensLayout(fullStackGraph, {
      lens: 'data_lifecycle',
      scopeParentId: null,
      entityFilterId: 'l4:db:order',
    });
    expect(layout1).toEqual(layout2);
  });
});

describe('Contracts & Blast Radius, Search, and Noise Suppression', () => {
  const richGraph: StrataGraph = {
    ...fullStackGraph,
    nodes: [
      ...fullStackGraph.nodes,
      makeNode('l3:cap:checkout', 'Checkout', 'L3', 'capability', 'l1:system:root'),
      makeNode('l3:cap:catalog', 'Catalog', 'L3', 'capability', 'l1:system:root'),
      {
        ...makeNode('l4:svc:logger', 'AppLogger', 'L4', 'service', 'l3:cap:checkout'),
        sourceRefs: [{ file: 'src/utils/logger.ts', startLine: 1, endLine: 20 }],
      },
      {
        ...makeNode('l4:svc:envsvc', 'BillingConfig', 'L4', 'service', 'l3:cap:checkout'),
        contract: { envVars: ['STRIPE_SECRET_KEY'] },
        sideEffects: {
          readsDb: [],
          writesDb: [],
          callsExternal: [],
          readsEnv: ['STRIPE_SECRET_KEY'],
          mutatesState: [],
        },
      },
    ],
    edges: [
      ...fullStackGraph.edges,
      { id: 'e8', source: 'l4:svc:payment', target: 'l4:svc:logger', kind: 'CALLS_INTERNAL' },
    ],
  };

  it('computes 1-hop, 2-hop, and full upstream/downstream blast radius with capability & endpoint counts', () => {
    const hop1 = computeBlastRadius(richGraph, 'l4:api:checkout', 1)!;
    expect(Array.from(hop1.upstreamIds).sort()).toEqual(['l4:ui:checkout']);
    expect(Array.from(hop1.downstreamIds).sort()).toEqual(['l4:db:order', 'l4:svc:payment']);
    expect(hop1.impactedCapabilityCount).toBe(1);
    expect(hop1.impactedEndpointCount).toBe(1);

    const hop2 = computeBlastRadius(richGraph, 'l4:api:checkout', 2)!;
    expect(Array.from(hop2.downstreamIds).sort()).toEqual([
      'l1:ext:stripe',
      'l4:db:order',
      'l4:svc:logger',
      'l4:svc:payment',
    ]);

    const fullFromDb = computeBlastRadius(richGraph, 'l4:db:order', 'full')!;
    expect(Array.from(fullFromDb.upstreamIds).sort()).toEqual([
      'l4:api:checkout',
      'l4:svc:payment',
      'l4:ui:checkout',
    ]);
    expect(Array.from(fullFromDb.downstreamIds)).toEqual([]);
  });

  it('isolates blast radius subgraph deterministically when isolateImpact is enabled', async () => {
    const isolated = getContractsBlastRadiusSubgraph(richGraph, 'l4:api:checkout', 1, true);
    expect(isolated.nodes.map((n) => n.id)).toEqual([
      'l4:api:checkout',
      'l4:db:order',
      'l4:svc:payment',
      'l4:ui:checkout',
    ]);
    expect(isolated.edges.map((e) => e.id)).toEqual(['e1', 'e2', 'e7']);

    const layout1 = await computeLensLayout(richGraph, {
      lens: 'contracts_blast_radius',
      scopeParentId: null,
      selectedNodeId: 'l4:api:checkout',
      hopDepth: 1,
      isolateImpact: true,
    });
    const layout2 = await computeLensLayout(richGraph, {
      lens: 'contracts_blast_radius',
      scopeParentId: null,
      selectedNodeId: 'l4:api:checkout',
      hopDepth: 1,
      isolateImpact: true,
    });
    expect(layout1).toEqual(layout2);
  });

  it('supports fuzzy search across node names, routes, entities, and env vars', () => {
    const envMatches = searchNodes(richGraph, 'STRIPE_SECRET');
    expect(envMatches[0]?.node.id).toBe('l4:svc:envsvc');
    expect(envMatches[0]?.matchedField).toBe('env');

    const routeMatches = searchNodes(richGraph, '/api/products');
    expect(routeMatches[0]?.node.id).toBe('l4:api:products');

    const fuzzyMatches = searchNodes(richGraph, 'pymntsvc');
    expect(fuzzyMatches.some((m) => m.node.id === 'l4:svc:payment')).toBe(true);
  });

  it('suppresses utility/logging noise nodes without hiding domain nodes with side effects', () => {
    const loggerNode = richGraph.nodes.find((n) => n.id === 'l4:svc:logger')!;
    const envNode = richGraph.nodes.find((n) => n.id === 'l4:svc:envsvc')!;
    const dbNode = richGraph.nodes.find((n) => n.id === 'l4:db:order')!;

    expect(isNoiseNode(loggerNode)).toBe(true);
    expect(isNoiseNode(envNode)).toBe(false);
    expect(isNoiseNode(dbNode)).toBe(false);

    const filtered = applyNoiseSuppression(richGraph.nodes, richGraph.edges, true);
    expect(filtered.suppressedCount).toBe(1);
    expect(filtered.nodes.some((n) => n.id === 'l4:svc:logger')).toBe(false);
    expect(filtered.edges.some((e) => e.id === 'e8')).toBe(false);
  });
});

describe('Slice 5: Rules & Verification Overlay helpers', () => {
  it('classifies branchDensity into low, medium, and high rule-density tiers', () => {
    expect(getRuleDensityTier(0)).toBe('low');
    expect(getRuleDensityTier(2)).toBe('low');
    expect(getRuleDensityTier(3)).toBe('medium');
    expect(getRuleDensityTier(7)).toBe('medium');
    expect(getRuleDensityTier(8)).toBe('high');
    expect(getRuleDensityTier(15)).toBe('high');
  });

  it('resolves verification badges and linked test files for direct and rolled-up ancestor nodes', () => {
    const graphWithTests: StrataGraph = {
      ...fullStackGraph,
      nodes: [
        ...fullStackGraph.nodes,
        makeNode('l3:cap:checkout', 'Checkout', 'L3', 'capability', 'l1:system:root'),
        {
          id: 'l4:test:payment',
          name: 'payment.test.ts',
          abstractionLevel: 'L4',
          kind: 'seam',
          parentId: 'l2:container:test-suite',
          contract: { protocol: 'test:unit' },
          sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
          metrics: { fanIn: 0, fanOut: 1, branchDensity: 0, testTouchCount: 0 },
          sourceRefs: [{ file: 'tests/payment.test.ts', startLine: 1, endLine: 20 }],
        },
        {
          id: 'l4:test:checkout-e2e',
          name: 'checkout.spec.ts',
          abstractionLevel: 'L4',
          kind: 'seam',
          parentId: 'l2:container:test-suite',
          contract: { protocol: 'test:e2e' },
          sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
          metrics: { fanIn: 0, fanOut: 1, branchDensity: 0, testTouchCount: 0 },
          sourceRefs: [{ file: 'e2e/checkout.spec.ts', startLine: 1, endLine: 30 }],
        },
      ],
      edges: [
        ...fullStackGraph.edges,
        { id: 'et1', source: 'l4:test:payment', target: 'l4:svc:payment', kind: 'TESTS', label: 'unit' },
        { id: 'et2', source: 'l4:test:checkout-e2e', target: 'l4:api:checkout', kind: 'TESTS', label: 'e2e' },
      ],
    };

    const paymentVerif = getVerificationSummary(graphWithTests, 'l4:svc:payment');
    expect(paymentVerif.badge).toBe('unit');
    expect(paymentVerif.linkedTests.map((t) => t.file)).toEqual(['tests/payment.test.ts']);

    const checkoutCapVerif = getVerificationSummary(graphWithTests, 'l3:cap:checkout');
    expect(checkoutCapVerif.badge).toBe('e2e');
    expect(checkoutCapVerif.linkedTests.map((t) => t.file)).toEqual([
      'e2e/checkout.spec.ts',
      'tests/payment.test.ts',
    ]);

    const untestedVerif = getVerificationSummary(graphWithTests, 'l4:api:products');
    expect(untestedVerif.badge).toBe('untested');
    expect(untestedVerif.linkedTests).toEqual([]);
  });
});
