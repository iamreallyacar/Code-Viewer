import { describe, expect, it } from 'vitest';
import {
  computeCurvedEdgePath,
  computeLightingState,
  computeSpatialLayout,
  computeTerritoryHulls,
  depthOfFieldEdgeOpacity,
  depthOfFieldNodeOpacity,
  getEdgeStrokeWidth,
  zoomToFocalLevel,
} from '../src/spatial';
import type { StrataGraph } from '../src/types';

const multiLevelGraph: StrataGraph = {
  schemaVersion: '1.0.0',
  repoName: 'shop',
  rootId: 'l1:system:shop',
  nodes: [
    {
      id: 'l1:system:shop',
      name: 'shop',
      abstractionLevel: 'L1',
      kind: 'system',
      parentId: null,
      contract: {},
      sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 0, fanOut: 2, branchDensity: 0, testTouchCount: 0 },
      sourceRefs: [],
    },
    {
      id: 'l1:datastore:postgres',
      name: 'PostgreSQL',
      abstractionLevel: 'L1',
      kind: 'datastore',
      parentId: null,
      contract: {},
      sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 1, fanOut: 0, branchDensity: 0, testTouchCount: 0 },
      sourceRefs: [],
    },
    {
      id: 'l2:container:web',
      name: 'web',
      abstractionLevel: 'L2',
      kind: 'container',
      parentId: 'l1:system:shop',
      contract: {},
      sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 0, fanOut: 1, branchDensity: 0, testTouchCount: 0 },
      sourceRefs: [],
    },
    {
      id: 'l3:cap:checkout',
      name: 'Checkout',
      abstractionLevel: 'L3',
      kind: 'capability',
      parentId: 'l2:container:web',
      contract: {},
      sideEffects: { readsDb: [], writesDb: ['Order'], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 0, fanOut: 1, branchDensity: 4, testTouchCount: 1 },
      sourceRefs: [],
    },
    {
      id: 'l4:ui:checkout',
      name: '/checkout',
      abstractionLevel: 'L4',
      kind: 'ui_route',
      parentId: 'l3:cap:checkout',
      contract: { path: '/checkout' },
      sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 0, fanOut: 1, branchDensity: 1, testTouchCount: 0 },
      sourceRefs: [],
    },
    {
      id: 'l4:api:checkout',
      name: 'POST /api/checkout',
      abstractionLevel: 'L4',
      kind: 'api_endpoint',
      parentId: 'l3:cap:checkout',
      contract: { method: 'POST', path: '/api/checkout' },
      sideEffects: { readsDb: [], writesDb: ['Order'], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 1, fanOut: 1, branchDensity: 9, testTouchCount: 2 },
      sourceRefs: [],
    },
    {
      id: 'l4:db:order',
      name: 'Order',
      abstractionLevel: 'L4',
      kind: 'db_entity',
      parentId: 'l3:cap:checkout',
      contract: { fields: ['id', 'total'] },
      sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 1, fanOut: 0, branchDensity: 0, testTouchCount: 0 },
      sourceRefs: [],
    },
  ],
  edges: [
    { id: 'e:l1:db', source: 'l1:system:shop', target: 'l1:datastore:postgres', kind: 'WRITES_ENTITY', aggregatedCount: 4 },
    { id: 'e:ui:api', source: 'l4:ui:checkout', target: 'l4:api:checkout', kind: 'CALLS_HTTP', label: 'POST /api/checkout' },
    { id: 'e:api:order', source: 'l4:api:checkout', target: 'l4:db:order', kind: 'WRITES_ENTITY', label: 'writes Order' },
  ],
  diagnostics: [],
};

describe('Spatial Engine (v2)', () => {
  it('computes deterministic layouts with all L1-L4 nodes simultaneously', () => {
    const t1 = computeSpatialLayout(multiLevelGraph, 'territories');
    const t2 = computeSpatialLayout(multiLevelGraph, 'territories');
    expect(t1.nodes).toHaveLength(multiLevelGraph.nodes.length);
    expect(t1.nodes.map((n) => ({ id: n.node.id, x: n.x, y: n.y }))).toEqual(
      t2.nodes.map((n) => ({ id: n.node.id, x: n.x, y: n.y })),
    );

    const c1 = computeSpatialLayout(multiLevelGraph, 'constellation');
    const c2 = computeSpatialLayout(multiLevelGraph, 'constellation');
    expect(c1.nodes).toHaveLength(multiLevelGraph.nodes.length);
    expect(c1.nodes.map((n) => ({ id: n.node.id, x: n.x, y: n.y }))).toEqual(
      c2.nodes.map((n) => ({ id: n.node.id, x: n.x, y: n.y })),
    );
  });

  it('produces progressive hub radii and containment tethers in Constellation mode', () => {
    const layout = computeSpatialLayout(multiLevelGraph, 'constellation');
    const rL1 = layout.nodeById.get('l1:system:shop')!.radius;
    const rL2 = layout.nodeById.get('l2:container:web')!.radius;
    const rL3 = layout.nodeById.get('l3:cap:checkout')!.radius;
    const rL4 = layout.nodeById.get('l4:ui:checkout')!.radius;
    expect(rL1).toBeGreaterThan(rL2);
    expect(rL2).toBeGreaterThan(rL3);
    expect(rL3).toBeGreaterThan(rL4);
    expect(layout.tethers.length).toBe(5);
  });

  it('dynamically updates parent territory hulls when a child node is dragged', () => {
    const layout = computeSpatialLayout(multiLevelGraph, 'territories');
    const hullsBefore = computeTerritoryHulls(multiLevelGraph, layout.positions);
    expect(hullsBefore.some((h) => h.nodeId === 'l3:cap:checkout')).toBe(true);

    const dragged = new Map(layout.positions);
    const orig = dragged.get('l4:api:checkout')!;
    dragged.set('l4:api:checkout', { x: orig.x + 250, y: orig.y + 180 });

    const hullsAfter = computeTerritoryHulls(multiLevelGraph, dragged);
    const beforeCap = hullsBefore.find((h) => h.nodeId === 'l3:cap:checkout')!;
    const afterCap = hullsAfter.find((h) => h.nodeId === 'l3:cap:checkout')!;
    expect(afterCap.path).not.toEqual(beforeCap.path);
  });

  it('applies depth-of-field opacity from L1 crisp to L4 ghost and scales curved edge weights', () => {
    expect(zoomToFocalLevel(0.6)).toBe(1);
    expect(zoomToFocalLevel(1.1)).toBe(2);
    expect(zoomToFocalLevel(1.8)).toBe(3);
    expect(zoomToFocalLevel(2.5)).toBe(4);

    const opL1 = depthOfFieldNodeOpacity(1, 1);
    const opL2 = depthOfFieldNodeOpacity(2, 1);
    const opL3 = depthOfFieldNodeOpacity(3, 1);
    const opL4 = depthOfFieldNodeOpacity(4, 1);
    expect(opL1).toBe(1);
    expect(opL1).toBeGreaterThan(opL2);
    expect(opL2).toBeGreaterThan(opL3);
    expect(opL3).toBeGreaterThan(opL4);

    expect(depthOfFieldEdgeOpacity(1, 1, 1)).toBeGreaterThan(depthOfFieldEdgeOpacity(4, 4, 1));

    const w1 = getEdgeStrokeWidth(multiLevelGraph.edges[1]);
    const w4 = getEdgeStrokeWidth(multiLevelGraph.edges[0]);
    expect(w4).toBeGreaterThan(w1);

    const curve = computeCurvedEdgePath({ x: 0, y: 0 }, { x: 120, y: 40 }, 'e:ui:api');
    expect(curve.path).toContain(' Q ');
  });

  it('computes Focus-in-Context and perspective lighting modes in place', () => {
    // Focus-in-context on L4 API endpoint shifts focal plane to L4 and dims unrelated nodes
    const focused = computeLightingState(multiLevelGraph, {
      lens: 'architecture',
      zoom: 0.7,
      selectedNodeId: 'l4:api:checkout',
      flowAnchorId: null,
      entityFilterId: null,
      hopDepth: 1,
      isolateImpact: false,
    });
    expect(focused.focalLevel).toBe(4);
    expect(focused.nodes.get('l4:api:checkout')!.opacity).toBe(1);
    expect(focused.nodes.get('l4:ui:checkout')!.highlighted).toBe(true);
    expect(focused.nodes.get('l1:datastore:postgres')!.dimmed).toBe(true);

    // Execution flow lighting highlights traced path
    const flow = computeLightingState(multiLevelGraph, {
      lens: 'execution_flow',
      zoom: 0.7,
      selectedNodeId: null,
      flowAnchorId: 'l4:ui:checkout',
      entityFilterId: null,
      hopDepth: 1,
      isolateImpact: false,
    });
    expect(flow.nodes.get('l4:ui:checkout')!.role).toBe('anchor');
    expect(flow.nodes.get('l4:api:checkout')!.highlighted).toBe(true);
    expect(flow.nodes.get('l4:db:order')!.highlighted).toBe(true);
    expect(flow.nodes.get('l1:datastore:postgres')!.dimmed).toBe(true);

    // Data lifecycle lighting highlights entities and writers
    const data = computeLightingState(multiLevelGraph, {
      lens: 'data_lifecycle',
      zoom: 0.7,
      selectedNodeId: null,
      flowAnchorId: null,
      entityFilterId: 'l4:db:order',
      hopDepth: 1,
      isolateImpact: false,
    });
    expect(data.nodes.get('l4:db:order')!.highlighted).toBe(true);
    expect(data.nodes.get('l4:api:checkout')!.highlighted).toBe(true);
    expect(data.nodes.get('l4:ui:checkout')!.dimmed).toBe(true);

    // Contracts & Blast Radius lighting marks upstream & downstream
    const blast = computeLightingState(multiLevelGraph, {
      lens: 'contracts_blast_radius',
      zoom: 0.7,
      selectedNodeId: 'l4:api:checkout',
      flowAnchorId: null,
      entityFilterId: null,
      hopDepth: 1,
      isolateImpact: true,
    });
    expect(blast.nodes.get('l4:ui:checkout')!.role).toBe('upstream');
    expect(blast.nodes.get('l4:db:order')!.role).toBe('downstream');
    expect(blast.nodes.get('l1:datastore:postgres')!.opacity).toBeLessThan(0.1);
  });
});
