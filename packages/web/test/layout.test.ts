import { describe, expect, it } from 'vitest';
import { computeDeterministicLayout, getBreadcrumbs, getVisibleScope } from '../src/layout';
import type { StrataGraph } from '../src/types';

const sampleGraph: StrataGraph = {
  schemaVersion: '1.0.0',
  repoName: 'demo',
  rootId: 'l1:system:root',
  nodes: [
    {
      id: 'l1:system:root',
      name: 'demo',
      abstractionLevel: 'L1',
      kind: 'system',
      parentId: null,
      contract: {},
      sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 0, fanOut: 1, branchDensity: 0, testTouchCount: 0 },
      sourceRefs: [],
    },
    {
      id: 'l1:datastore:db',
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
      parentId: 'l1:system:root',
      contract: {},
      sideEffects: { readsDb: [], writesDb: [], callsExternal: [], readsEnv: [], mutatesState: [] },
      metrics: { fanIn: 0, fanOut: 0, branchDensity: 0, testTouchCount: 0 },
      sourceRefs: [],
    },
  ],
  edges: [
    { id: 'e1', source: 'l1:system:root', target: 'l1:datastore:db', kind: 'READS_ENTITY', label: 'PostgreSQL' },
    { id: 'e2', source: 'l1:system:root', target: 'l2:container:web', kind: 'CONTAINS' },
  ],
  diagnostics: [],
};

describe('Viewer ELK layout & drill-down scope', () => {
  it('filters visible nodes by scopeParentId and computes breadcrumbs', () => {
    const l1 = getVisibleScope(sampleGraph, null);
    expect(l1.nodes.map((n) => n.id)).toEqual(['l1:datastore:db', 'l1:system:root']);
    expect(l1.childCounts.get('l1:system:root')).toBe(1);

    const l2 = getVisibleScope(sampleGraph, 'l1:system:root');
    expect(l2.nodes.map((n) => n.id)).toEqual(['l2:container:web']);

    const crumbs = getBreadcrumbs(sampleGraph, 'l1:system:root');
    expect(crumbs).toEqual([
      { id: null, label: 'System Context (L1)' },
      { id: 'l1:system:root', label: 'demo (L1)' },
    ]);
  });

  it('produces deterministic ELK coordinates across repeated runs', async () => {
    const run1 = await computeDeterministicLayout(sampleGraph, null);
    const run2 = await computeDeterministicLayout(sampleGraph, null);
    expect(run1).toEqual(run2);
    expect(run1.nodes).toHaveLength(2);
    expect(run1.edges).toHaveLength(1);
  });
});
