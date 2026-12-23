import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js';
import {
  applyNoiseSuppression,
  getContractsBlastRadiusSubgraph,
  getDataLifecycleSubgraph,
  getExecutionFlowSubgraph,
  type HopDepth,
  type LensId,
} from './lenses';
import type { GraphEdge, GraphNode, StrataGraph } from './types';

export interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
  childCount: number;
}

export interface PositionedEdge {
  edge: GraphEdge;
  points: Array<{ x: number; y: number }>;
}

export interface LayoutResult {
  width: number;
  height: number;
  nodes: PositionedNode[];
  edges: PositionedEdge[];
}

export interface LensLayoutOptions {
  lens: LensId;
  scopeParentId: string | null;
  flowAnchorId?: string | null;
  entityFilterId?: string | null;
  selectedNodeId?: string | null;
  hopDepth?: HopDepth;
  isolateImpact?: boolean;
  suppressNoise?: boolean;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 76;

export function getVisibleScope(
  graph: StrataGraph,
  scopeParentId: string | null,
): { nodes: GraphNode[]; edges: GraphEdge[]; childCounts: Map<string, number> } {
  const childCounts = new Map<string, number>();
  for (const node of graph.nodes) {
    if (node.parentId) {
      childCounts.set(node.parentId, (childCounts.get(node.parentId) ?? 0) + 1);
    }
  }

  const visibleNodes = graph.nodes
    .filter((n) => n.parentId === scopeParentId)
    .sort((a, b) => a.id.localeCompare(b.id));

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = graph.edges
    .filter((e) => e.kind !== 'CONTAINS' && visibleIds.has(e.source) && visibleIds.has(e.target))
    .sort((a, b) => a.id.localeCompare(b.id));

  return { nodes: visibleNodes, edges: visibleEdges, childCounts };
}

export function getBreadcrumbs(graph: StrataGraph, scopeParentId: string | null): Array<{ id: string | null; label: string }> {
  const crumbs: Array<{ id: string | null; label: string }> = [{ id: null, label: 'System Context (L1)' }];
  if (!scopeParentId) return crumbs;

  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const chain: GraphNode[] = [];
  let current: GraphNode | undefined = nodeById.get(scopeParentId);
  while (current) {
    chain.unshift(current);
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }

  for (const item of chain) {
    crumbs.push({ id: item.id, label: `${item.name} (${item.abstractionLevel})` });
  }
  return crumbs;
}

async function layoutSubgraph(
  nodes: GraphNode[],
  edges: GraphEdge[],
  childCounts: Map<string, number>,
  direction: 'DOWN' | 'RIGHT',
): Promise<LayoutResult> {
  if (nodes.length === 0) {
    return { width: 800, height: 500, nodes: [], edges: [] };
  }

  const elk = new ELK();
  const elkGraph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.spacing.nodeNode': '40',
      'elk.layered.spacing.nodeNodeBetweenLayers': '64',
      'elk.padding': '[top=40,left=40,bottom=40,right=40]',
    },
    children: nodes.map((node) => ({
      id: node.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    })),
    edges: edges.map((edge) => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    })),
  };

  const laidOut = await elk.layout(elkGraph);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(edges.map((e) => [e.id, e]));

  const positionedNodes: PositionedNode[] = (laidOut.children ?? []).map((child) => ({
    node: nodeMap.get(child.id)!,
    x: Math.round(child.x ?? 0),
    y: Math.round(child.y ?? 0),
    width: Math.round(child.width ?? NODE_WIDTH),
    height: Math.round(child.height ?? NODE_HEIGHT),
    childCount: childCounts.get(child.id) ?? 0,
  }));

  const positionedEdges: PositionedEdge[] = (laidOut.edges ?? []).map((e) => {
    const points: Array<{ x: number; y: number }> = [];
    for (const section of e.sections ?? []) {
      points.push({ x: Math.round(section.startPoint.x), y: Math.round(section.startPoint.y) });
      for (const bend of section.bendPoints ?? []) {
        points.push({ x: Math.round(bend.x), y: Math.round(bend.y) });
      }
      points.push({ x: Math.round(section.endPoint.x), y: Math.round(section.endPoint.y) });
    }
    return {
      edge: edgeMap.get(e.id)!,
      points,
    };
  });

  return {
    width: Math.max(800, Math.round((laidOut.width ?? 800) + 40)),
    height: Math.max(500, Math.round((laidOut.height ?? 500) + 40)),
    nodes: positionedNodes,
    edges: positionedEdges,
  };
}

export async function computeLensLayout(
  graph: StrataGraph,
  options: LensLayoutOptions,
): Promise<LayoutResult> {
  const suppress = Boolean(options.suppressNoise);

  if (options.lens === 'execution_flow') {
    const sub = getExecutionFlowSubgraph(graph, options.flowAnchorId ?? null);
    const filtered = applyNoiseSuppression(sub.nodes, sub.edges, suppress);
    return layoutSubgraph(filtered.nodes, filtered.edges, sub.childCounts, sub.direction);
  }

  if (options.lens === 'data_lifecycle') {
    const sub = getDataLifecycleSubgraph(graph, options.entityFilterId ?? null);
    const filtered = applyNoiseSuppression(sub.nodes, sub.edges, suppress);
    return layoutSubgraph(filtered.nodes, filtered.edges, sub.childCounts, sub.direction);
  }

  if (options.lens === 'contracts_blast_radius') {
    const sub = getContractsBlastRadiusSubgraph(
      graph,
      options.selectedNodeId ?? null,
      options.hopDepth ?? 1,
      Boolean(options.isolateImpact),
    );
    const filtered = applyNoiseSuppression(sub.nodes, sub.edges, suppress);
    return layoutSubgraph(filtered.nodes, filtered.edges, sub.childCounts, sub.direction);
  }

  const { nodes, edges, childCounts } = getVisibleScope(graph, options.scopeParentId);
  const filtered = applyNoiseSuppression(nodes, edges, suppress);
  return layoutSubgraph(filtered.nodes, filtered.edges, childCounts, 'DOWN');
}

export async function computeDeterministicLayout(
  graph: StrataGraph,
  scopeParentId: string | null,
): Promise<LayoutResult> {
  return computeLensLayout(graph, { lens: 'architecture', scopeParentId });
}
