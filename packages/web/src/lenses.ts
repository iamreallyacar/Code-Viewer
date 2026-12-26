import type { GraphEdge, GraphNode, StrataGraph } from './types';

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type LensId =
  | 'architecture'
  | 'execution_flow'
  | 'data_lifecycle'
  | 'contracts_blast_radius';

export type HopDepth = 1 | 2 | 'full';

export interface BlastRadiusResult {
  anchorId: string;
  upstreamIds: Set<string>;
  downstreamIds: Set<string>;
  allImpactedIds: Set<string>;
  impactedEdgeIds: Set<string>;
  impactedCapabilityCount: number;
  impactedEndpointCount: number;
}

export interface SearchMatch {
  node: GraphNode;
  score: number;
  matchedField: string;
}

export type RuleDensityTier = 'low' | 'medium' | 'high';
export type VerificationBadge = 'untested' | 'unit' | 'integration' | 'e2e';

export interface LinkedTestInfo {
  id: string;
  name: string;
  file: string;
  category: 'unit' | 'integration' | 'e2e';
}

export interface VerificationSummary {
  badge: VerificationBadge;
  linkedTests: LinkedTestInfo[];
}

export interface LensSubgraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  childCounts: Map<string, number>;
  direction: 'DOWN' | 'RIGHT';
  activeAnchorId: string | null;
}

const ENTRY_POINT_KINDS = new Set(['ui_route', 'api_endpoint', 'seam']);

const EXECUTION_FLOW_TRAVERSAL_KINDS = new Set([
  'CALLS_HTTP',
  'CALLS_INTERNAL',
  'CALLS_EXTERNAL',
  'READS_ENTITY',
  'WRITES_ENTITY',
  'MUTATES_STATE',
]);

export const FLOW_EDGE_KINDS = new Set([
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

function isRealEntryPoint(node: GraphNode): boolean {
  if (!ENTRY_POINT_KINDS.has(node.kind)) return false;
  if (node.kind === 'seam') {
    if (node.contract.protocol?.startsWith('test:')) return false;
    if (node.abstractionLevel !== 'L4') return false;
  }
  return true;
}

export function getExecutionEntryPoints(graph: StrataGraph): GraphNode[] {
  const outgoingFlowCount = new Map<string, number>();
  for (const e of graph.edges) {
    if (EXECUTION_FLOW_TRAVERSAL_KINDS.has(e.kind)) {
      outgoingFlowCount.set(e.source, (outgoingFlowCount.get(e.source) ?? 0) + 1);
    }
  }

  const byFlowThenId = (a: GraphNode, b: GraphNode) => {
    const aHas = (outgoingFlowCount.get(a.id) ?? 0) > 0 ? 1 : 0;
    const bHas = (outgoingFlowCount.get(b.id) ?? 0) > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    return compareCodeUnits(a.id, b.id);
  };

  const primary = graph.nodes.filter(isRealEntryPoint).sort(byFlowThenId);

  if (primary.length > 0) {
    return primary;
  }

  return graph.nodes
    .filter((n) => (outgoingFlowCount.get(n.id) ?? 0) > 0)
    .sort(byFlowThenId);
}

export function getDataEntities(graph: StrataGraph): GraphNode[] {
  const entities = graph.nodes
    .filter((n) => n.kind === 'db_entity')
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  if (entities.length > 0) {
    return entities;
  }

  return graph.nodes
    .filter((n) => n.kind === 'datastore')
    .sort((a, b) => compareCodeUnits(a.id, b.id));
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
    .filter((e) => EXECUTION_FLOW_TRAVERSAL_KINDS.has(e.kind))
    .sort((a, b) => compareCodeUnits(a.id, b.id));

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
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  const edges = Array.from(collectedEdges.values()).sort((a, b) => compareCodeUnits(a.id, b.id));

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
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  const visibleNodeIds = new Set<string>(targetEntityIds);
  for (const edge of lifecycleEdges) {
    visibleNodeIds.add(edge.source);
  }

  const nodes = Array.from(visibleNodeIds)
    .map((id) => nodeById.get(id)!)
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  return {
    nodes,
    edges: lifecycleEdges,
    childCounts,
    direction: 'RIGHT',
    activeAnchorId: entityFilterId && targetEntityIds.has(entityFilterId) ? entityFilterId : null,
  };
}

export function isBoundarySeamNode(node: GraphNode): boolean {
  return (
    node.kind === 'seam' ||
    node.kind === 'db_entity' ||
    node.kind === 'api_endpoint' ||
    node.kind === 'external_service' ||
    (node.contract.envVars?.length ?? 0) > 0
  );
}

export function computeBlastRadius(
  graph: StrataGraph,
  anchorId: string,
  hopDepth: HopDepth,
): BlastRadiusResult | null {
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  if (!nodeById.has(anchorId)) return null;

  const maxHops = hopDepth === 'full' ? Number.POSITIVE_INFINITY : hopDepth;
  const depEdges = graph.edges
    .filter((e) => FLOW_EDGE_KINDS.has(e.kind) && nodeById.has(e.source) && nodeById.has(e.target))
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  const outgoingBySource = new Map<string, GraphEdge[]>();
  const incomingByTarget = new Map<string, GraphEdge[]>();
  for (const edge of depEdges) {
    const outList = outgoingBySource.get(edge.source) ?? [];
    outList.push(edge);
    outgoingBySource.set(edge.source, outList);

    const inList = incomingByTarget.get(edge.target) ?? [];
    inList.push(edge);
    incomingByTarget.set(edge.target, inList);
  }

  const downstreamIds = new Set<string>();
  const upstreamIds = new Set<string>();
  const impactedEdgeIds = new Set<string>();

  // Downstream BFS (anchor -> dependents)
  const downVisited = new Map<string, number>([[anchorId, 0]]);
  const downQueue: Array<{ id: string; depth: number }> = [{ id: anchorId, depth: 0 }];
  while (downQueue.length > 0) {
    const { id, depth } = downQueue.shift()!;
    if (depth >= maxHops) continue;
    for (const edge of outgoingBySource.get(id) ?? []) {
      impactedEdgeIds.add(edge.id);
      if (edge.target !== anchorId) {
        downstreamIds.add(edge.target);
      }
      if (!downVisited.has(edge.target)) {
        downVisited.set(edge.target, depth + 1);
        downQueue.push({ id: edge.target, depth: depth + 1 });
      }
    }
  }

  // Upstream BFS (callers -> anchor)
  const upVisited = new Map<string, number>([[anchorId, 0]]);
  const upQueue: Array<{ id: string; depth: number }> = [{ id: anchorId, depth: 0 }];
  while (upQueue.length > 0) {
    const { id, depth } = upQueue.shift()!;
    if (depth >= maxHops) continue;
    for (const edge of incomingByTarget.get(id) ?? []) {
      impactedEdgeIds.add(edge.id);
      if (edge.source !== anchorId) {
        upstreamIds.add(edge.source);
      }
      if (!upVisited.has(edge.source)) {
        upVisited.set(edge.source, depth + 1);
        upQueue.push({ id: edge.source, depth: depth + 1 });
      }
    }
  }

  const allImpactedIds = new Set<string>([anchorId, ...upstreamIds, ...downstreamIds]);

  const impactedCapabilities = new Set<string>();
  let impactedEndpointCount = 0;

  for (const id of allImpactedIds) {
    const node = nodeById.get(id);
    if (!node) continue;
    if (node.kind === 'api_endpoint') {
      impactedEndpointCount += 1;
    }
    let cur: GraphNode | undefined = node;
    while (cur) {
      if (cur.kind === 'capability') {
        impactedCapabilities.add(cur.id);
        break;
      }
      cur = cur.parentId ? nodeById.get(cur.parentId) : undefined;
    }
  }

  return {
    anchorId,
    upstreamIds,
    downstreamIds,
    allImpactedIds,
    impactedEdgeIds,
    impactedCapabilityCount: impactedCapabilities.size,
    impactedEndpointCount,
  };
}

export function getContractsBlastRadiusSubgraph(
  graph: StrataGraph,
  selectedNodeId: string | null,
  hopDepth: HopDepth,
  isolateImpact: boolean,
): LensSubgraph {
  const childCounts = computeChildCounts(graph);
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  const depEdges = graph.edges
    .filter((e) => FLOW_EDGE_KINDS.has(e.kind) && nodeById.has(e.source) && nodeById.has(e.target))
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  if (isolateImpact && selectedNodeId && nodeById.has(selectedNodeId)) {
    const blast = computeBlastRadius(graph, selectedNodeId, hopDepth);
    if (blast) {
      const nodes = Array.from(blast.allImpactedIds)
        .map((id) => nodeById.get(id)!)
        .sort((a, b) => compareCodeUnits(a.id, b.id));
      const edges = depEdges.filter((e) => blast.impactedEdgeIds.has(e.id));
      return {
        nodes,
        edges,
        childCounts,
        direction: 'RIGHT',
        activeAnchorId: selectedNodeId,
      };
    }
  }

  const connectedIds = new Set<string>();
  for (const edge of depEdges) {
    connectedIds.add(edge.source);
    connectedIds.add(edge.target);
  }

  const candidateNodes = graph.nodes
    .filter((n) => isBoundarySeamNode(n) || connectedIds.has(n.id))
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  const nodes =
    candidateNodes.length > 0
      ? candidateNodes
      : graph.nodes.filter((n) => n.kind !== 'system').sort((a, b) => compareCodeUnits(a.id, b.id));

  const visibleIds = new Set(nodes.map((n) => n.id));
  const edges = depEdges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));

  return {
    nodes,
    edges,
    childCounts,
    direction: 'RIGHT',
    activeAnchorId: selectedNodeId && visibleIds.has(selectedNodeId) ? selectedNodeId : null,
  };
}

const NOISE_PROTECTED_KINDS = new Set([
  'system',
  'actor',
  'external_service',
  'datastore',
  'container',
  'seam',
  'capability',
  'api_endpoint',
  'db_entity',
]);

const NOISE_NAME_RE = /\b(log|logger|logging|dto|types?|util|utils|helper|helpers|constants?|format|formatter|button|icon|badge|spinner|modal|tooltip|primitive)\b/i;
const NOISE_PATH_RE = /(?:^|\/)(?:utils?|helpers?|logging|logger|dto|types?|primitives?|components\/ui)\//i;

function hasAnySideEffects(node: GraphNode): boolean {
  const se = node.sideEffects;
  return (
    se.readsDb.length > 0 ||
    se.writesDb.length > 0 ||
    se.callsExternal.length > 0 ||
    se.readsEnv.length > 0 ||
    se.mutatesState.length > 0
  );
}

export function isNoiseNode(node: GraphNode): boolean {
  if (NOISE_PROTECTED_KINDS.has(node.kind)) return false;
  if (hasAnySideEffects(node)) return false;
  if (NOISE_NAME_RE.test(node.name)) return true;
  return node.sourceRefs.some((ref) => NOISE_PATH_RE.test(ref.file));
}

export function applyNoiseSuppression(
  nodes: GraphNode[],
  edges: GraphEdge[],
  suppressNoise: boolean,
): { nodes: GraphNode[]; edges: GraphEdge[]; suppressedCount: number } {
  if (!suppressNoise) {
    return { nodes, edges, suppressedCount: 0 };
  }
  const keptNodes = nodes.filter((n) => !isNoiseNode(n));
  const keptIds = new Set(keptNodes.map((n) => n.id));
  const keptEdges = edges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target));
  return {
    nodes: keptNodes,
    edges: keptEdges,
    suppressedCount: nodes.length - keptNodes.length,
  };
}

function fuzzyScore(haystack: string, needle: string): number {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (!n) return 0;
  if (h === n) return 100;
  if (h.startsWith(n)) return 85;
  const idx = h.indexOf(n);
  if (idx !== -1) return 70 - Math.min(20, idx);

  let hi = 0;
  let ni = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  while (hi < h.length && ni < n.length) {
    if (h[hi] === n[ni]) {
      ni += 1;
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 0;
    }
    hi += 1;
  }
  if (ni < n.length) return 0;
  return 30 + Math.min(25, maxConsecutive * 5);
}

export function searchNodes(graph: StrataGraph, query: string, limit = 12): SearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const matches: SearchMatch[] = [];
  for (const node of graph.nodes) {
    const candidates: Array<{ field: string; value: string }> = [
      { field: 'name', value: node.name },
      { field: 'kind', value: node.kind },
      { field: 'id', value: node.id },
    ];
    if (node.contract.path) {
      candidates.push({ field: 'route', value: node.contract.path });
      if (node.contract.method) {
        candidates.push({ field: 'route', value: `${node.contract.method} ${node.contract.path}` });
      }
    }
    for (const envVar of node.contract.envVars ?? []) {
      candidates.push({ field: 'env', value: envVar });
    }
    for (const envVar of node.sideEffects.readsEnv) {
      candidates.push({ field: 'env', value: envVar });
    }

    let bestScore = 0;
    let bestField = 'name';
    for (const candidate of candidates) {
      const score = fuzzyScore(candidate.value, trimmed);
      if (score > bestScore) {
        bestScore = score;
        bestField = candidate.field;
      }
    }

    if (bestScore > 0) {
      matches.push({ node, score: bestScore, matchedField: bestField });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
    .slice(0, limit);
}

export function getRuleDensityTier(branchDensity: number): RuleDensityTier {
  if (branchDensity >= 8) return 'high';
  if (branchDensity >= 3) return 'medium';
  return 'low';
}

const VERIFICATION_RANK: Record<VerificationBadge, number> = {
  untested: 0,
  unit: 1,
  integration: 2,
  e2e: 3,
};

function parseTestCategory(edgeLabel?: string, protocol?: string): 'unit' | 'integration' | 'e2e' {
  const raw = (edgeLabel ?? protocol ?? '').toLowerCase();
  if (raw.includes('e2e')) return 'e2e';
  if (raw.includes('integration')) return 'integration';
  return 'unit';
}

export function getVerificationSummary(graph: StrataGraph, nodeId: string): VerificationSummary {
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const targetNode = nodeById.get(nodeId);
  if (!targetNode) {
    return { badge: 'untested', linkedTests: [] };
  }

  // Collect nodeId and all its descendants so L1-L3 nodes surface tests covering their children
  const scopeIds = new Set<string>([nodeId]);
  let added = true;
  while (added) {
    added = false;
    for (const n of graph.nodes) {
      if (n.parentId && scopeIds.has(n.parentId) && !scopeIds.has(n.id)) {
        scopeIds.add(n.id);
        added = true;
      }
    }
  }

  const linkedById = new Map<string, LinkedTestInfo>();
  let bestBadge: VerificationBadge = 'untested';

  for (const edge of graph.edges) {
    if (edge.kind !== 'TESTS') continue;
    if (!scopeIds.has(edge.target)) continue;
    const testNode = nodeById.get(edge.source);
    if (!testNode || testNode.kind === 'container') continue;

    const category = parseTestCategory(edge.label, testNode.contract.protocol);
    if (VERIFICATION_RANK[category] > VERIFICATION_RANK[bestBadge]) {
      bestBadge = category;
    }

    if (!linkedById.has(testNode.id)) {
      linkedById.set(testNode.id, {
        id: testNode.id,
        name: testNode.name,
        file: testNode.sourceRefs[0]?.file ?? testNode.name,
        category,
      });
    }
  }

  if (bestBadge === 'untested' && targetNode.metrics.testTouchCount > 0) {
    bestBadge = 'unit';
  }

  const linkedTests = Array.from(linkedById.values()).sort((a, b) =>
    compareCodeUnits(a.file, b.file),
  );

  return { badge: bestBadge, linkedTests };
}

export function computeAllVerificationSummaries(
  graph: StrataGraph,
): Map<string, VerificationSummary> {
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const directTests = new Map<string, Map<string, LinkedTestInfo>>();

  for (const edge of graph.edges) {
    if (edge.kind !== 'TESTS') continue;
    const testNode = nodeById.get(edge.source);
    if (!testNode || testNode.kind === 'container') continue;
    const category = parseTestCategory(edge.label, testNode.contract.protocol);
    const info: LinkedTestInfo = {
      id: testNode.id,
      name: testNode.name,
      file: testNode.sourceRefs[0]?.file ?? testNode.name,
      category,
    };

    // Propagate up ancestor chain in one pass
    let curId: string | null | undefined = edge.target;
    const visited = new Set<string>();
    while (curId && !visited.has(curId)) {
      visited.add(curId);
      let map = directTests.get(curId);
      if (!map) {
        map = new Map<string, LinkedTestInfo>();
        directTests.set(curId, map);
      }
      if (!map.has(info.id)) {
        map.set(info.id, info);
      }
      curId = nodeById.get(curId)?.parentId;
    }
  }

  const summaries = new Map<string, VerificationSummary>();
  for (const node of graph.nodes) {
    const map = directTests.get(node.id);
    let bestBadge: VerificationBadge = 'untested';
    const linkedTests: LinkedTestInfo[] = [];
    if (map) {
      for (const info of map.values()) {
        linkedTests.push(info);
        if (VERIFICATION_RANK[info.category] > VERIFICATION_RANK[bestBadge]) {
          bestBadge = info.category;
        }
      }
      linkedTests.sort((a, b) => compareCodeUnits(a.file, b.file));
    }
    if (bestBadge === 'untested' && node.metrics.testTouchCount > 0) {
      bestBadge = 'unit';
    }
    summaries.set(node.id, { badge: bestBadge, linkedTests });
  }
  return summaries;
}
