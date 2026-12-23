import type { GraphEdge, GraphNode, StrataGraph } from './types';

export type LensId = 'architecture' | 'execution_flow' | 'data_lifecycle';

export interface LensSubgraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  childCounts: Map<string, number>;
  direction: 'DOWN' | 'RIGHT';
  activeAnchorId: string | null;
}

const ENTRY_POINT_KINDS = new Set(['ui_route', 'api_endpoint', 'seam']);

const FLOW_EDGE_KINDS = new Set([
  'CALLS_HTTP',
  'CALLS_INTERNAL',
  'CALLS_EXTERNAL',
  'CONSUMES_CONTRACT',
  'IMPLEMENTS_CONTRACT',
  'READS_ENTITY',
  'WRITES_ENTITY',
  'MUTATES_STATE',
  'VALIDATES',
]);

const DATA_LIFECYCLE_EDGE_KINDS = new Set(['READS_ENTITY', 'WRITES_ENTITY', 'MUTATES_STATE']);

function computeChildCounts(graph: StrataGraph): Map<string, number> {
  const childCounts = new Map<string, number>();
  for (const node of graph.nodes) {
    if (node.parentId) {
      childCounts.set(node.parentId, (childCounts.get(node.parentId) ?? 0) + 1);
    }
  }
  return childCounts;
}

export function getExecutionEntryPoints(graph: StrataGraph): GraphNode[] {
  const outgoingFlowSources = new Set(
    graph.edges.filter((e) => FLOW_EDGE_KINDS.has(e.kind)).map((e) => e.source),
  );

  const primary = graph.nodes
    .filter((n) => ENTRY_POINT_KINDS.has(n.kind))
    .sort((a, b) => a.id.localeCompare(b.id));

  if (primary.length > 0) {
    return primary;
  }

  return graph.nodes
    .filter((n) => outgoingFlowSources.has(n.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getDataEntities(graph: StrataGraph): GraphNode[] {
  const entities = graph.nodes
    .filter((n) => n.kind === 'db_entity')
    .sort((a, b) => a.id.localeCompare(b.id));

  if (entities.length > 0) {
    return entities;
  }

  return graph.nodes
    .filter((n) => n.kind === 'datastore')
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getExecutionFlowSubgraph(
  graph: StrataGraph,
  anchorId: string | null,
): LensSubgraph {
  const childCounts = computeChildCounts(graph);
  const entryPoints = getExecutionEntryPoints(graph);
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  const resolvedAnchorId =
    anchorId && nodeById.has(anchorId)
      ? anchorId
      : entryPoints.length > 0
        ? entryPoints[0].id
        : null;

  if (!resolvedAnchorId) {
    return { nodes: [], edges: [], childCounts, direction: 'RIGHT', activeAnchorId: null };
  }

  const flowEdges = graph.edges
    .filter((e) => FLOW_EDGE_KINDS.has(e.kind))
    .sort((a, b) => a.id.localeCompare(b.id));

  const outgoingBySource = new Map<string, GraphEdge[]>();
  for (const edge of flowEdges) {
    const list = outgoingBySource.get(edge.source) ?? [];
    list.push(edge);
    outgoingBySource.set(edge.source, list);
  }

  const visitedNodes = new Set<string>([resolvedAnchorId]);
  const collectedEdges = new Map<string, GraphEdge>();
  const queue: string[] = [resolvedAnchorId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const outgoing = outgoingBySource.get(current) ?? [];
    for (const edge of outgoing) {
      if (!nodeById.has(edge.target)) continue;
      collectedEdges.set(edge.id, edge);
      if (!visitedNodes.has(edge.target)) {
        visitedNodes.add(edge.target);
        queue.push(edge.target);
      }
    }
  }

  const nodes = Array.from(visitedNodes)
    .map((id) => nodeById.get(id)!)
    .sort((a, b) => a.id.localeCompare(b.id));

  const edges = Array.from(collectedEdges.values()).sort((a, b) => a.id.localeCompare(b.id));

  return {
    nodes,
    edges,
    childCounts,
    direction: 'RIGHT',
    activeAnchorId: resolvedAnchorId,
  };
}

export function getDataLifecycleSubgraph(
  graph: StrataGraph,
  entityFilterId: string | null,
): LensSubgraph {
  const childCounts = computeChildCounts(graph);
  const allEntities = getDataEntities(graph);
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  const targetEntities =
    entityFilterId && allEntities.some((e) => e.id === entityFilterId)
      ? allEntities.filter((e) => e.id === entityFilterId)
      : allEntities;

  if (targetEntities.length === 0) {
    return { nodes: [], edges: [], childCounts, direction: 'RIGHT', activeAnchorId: null };
  }

  const targetEntityIds = new Set(targetEntities.map((e) => e.id));
  const lifecycleEdges = graph.edges
    .filter(
      (e) =>
        DATA_LIFECYCLE_EDGE_KINDS.has(e.kind) &&
        targetEntityIds.has(e.target) &&
        nodeById.has(e.source),
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const visibleNodeIds = new Set<string>(targetEntityIds);
  for (const edge of lifecycleEdges) {
    visibleNodeIds.add(edge.source);
  }

  const nodes = Array.from(visibleNodeIds)
    .map((id) => nodeById.get(id)!)
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    nodes,
    edges: lifecycleEdges,
    childCounts,
    direction: 'RIGHT',
    activeAnchorId: entityFilterId && targetEntityIds.has(entityFilterId) ? entityFilterId : null,
  };
}
