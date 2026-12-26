import type { EdgeKind, GraphEdge, GraphNode } from './ir.js';
import { compareCodeUnits } from './utils.js';

function getAncestors(nodeId: string, nodeById: Map<string, GraphNode>): string[] {
  const chain: string[] = [];
  let current: string | null | undefined = nodeId;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    chain.push(current);
    current = nodeById.get(current)?.parentId;
  }
  return chain;
}

function kindVerb(kind: EdgeKind): string {
  switch (kind) {
    case 'WRITES_ENTITY':
      return 'Writes';
    case 'READS_ENTITY':
      return 'Reads';
    case 'MUTATES_STATE':
      return 'Mutates';
    case 'CALLS_HTTP':
      return 'HTTP';
    case 'CALLS_EXTERNAL':
      return 'Calls';
    case 'CALLS_INTERNAL':
      return 'Uses';
    case 'TESTS':
      return 'Tests';
    default:
      return kind;
  }
}

export function rollupEdges(nodes: GraphNode[], edges: GraphEdge[]): GraphEdge[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const existingKeys = new Set<string>();
  for (const e of edges) {
    existingKeys.add(`${e.source}->${e.target}:${e.kind}`);
  }

  const buckets = new Map<
    string,
    { source: string; target: string; kind: EdgeKind; count: number; targetNames: Set<string> }
  >();

  for (const edge of edges) {
    if (edge.kind === 'CONTAINS') continue;
    const srcAncestors = getAncestors(edge.source, nodeById);
    const tgtAncestors = getAncestors(edge.target, nodeById);
    const srcSet = new Set(srcAncestors);
    const tgtSet = new Set(tgtAncestors);
    const leafTargetName = nodeById.get(edge.target)?.name ?? edge.target;

    for (const ancSrc of srcAncestors) {
      const srcNode = nodeById.get(ancSrc);
      if (!srcNode) continue;

      for (const ancTgt of tgtAncestors) {
        if (ancSrc === ancTgt) continue;
        // Skip the original leaf edge itself
        if (ancSrc === edge.source && ancTgt === edge.target) continue;
        // Skip if one is an ancestor of the other
        if (srcSet.has(ancTgt) || tgtSet.has(ancSrc)) continue;

        const tgtNode = nodeById.get(ancTgt);
        if (!tgtNode) continue;

        // Roll up between same-level siblings (same parentId) or to L1 boundary nodes (external_service / datastore / actor)
        const sameScope = srcNode.parentId === tgtNode.parentId;
        const toL1Boundary =
          tgtNode.abstractionLevel === 'L1' &&
          tgtNode.parentId === null &&
          (tgtNode.kind === 'external_service' || tgtNode.kind === 'datastore' || tgtNode.kind === 'actor');

        if (!sameScope && !toL1Boundary) continue;

        const key = `${ancSrc}->${ancTgt}:${edge.kind}`;
        if (existingKeys.has(key)) continue;

        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            source: ancSrc,
            target: ancTgt,
            kind: edge.kind,
            count: 0,
            targetNames: new Set<string>(),
          };
          buckets.set(key, bucket);
        }
        bucket.count += 1;
        bucket.targetNames.add(leafTargetName);
      }
    }
  }

  const rolledUp: GraphEdge[] = [...edges];
  for (const bucket of buckets.values()) {
    const names = Array.from(bucket.targetNames).sort(compareCodeUnits);
    const preview = names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '');
    const label = `${kindVerb(bucket.kind)}: ${preview}${bucket.count > 1 ? ` (${bucket.count})` : ''}`;
    rolledUp.push({
      id: `edge:${bucket.source}->${bucket.target}:${bucket.kind}`,
      source: bucket.source,
      target: bucket.target,
      kind: bucket.kind,
      label,
      aggregatedCount: bucket.count,
    });
  }

  return rolledUp;
}
