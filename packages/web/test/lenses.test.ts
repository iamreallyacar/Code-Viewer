import { describe, expect, it } from 'vitest';
import { computeLensLayout } from '../src/layout';
import {
  getDataEntities,
  getDataLifecycleSubgraph,
  getExecutionEntryPoints,
  getExecutionFlowSubgraph,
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
