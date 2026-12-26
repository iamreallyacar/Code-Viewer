import fs from 'node:fs';
import path from 'node:path';
import {
  emptyMetrics,
  emptySideEffects,
  type Diagnostic,
  type GraphEdge,
  type GraphNode,
} from './ir.js';
import { compareCodeUnits, slugify as baseSlugify } from './utils.js';

interface CapabilityOverride {
  name?: string;
  match?: string[];
}

interface StrataConfig {
  capabilities?: Record<string, CapabilityOverride>;
}

function slugify(value: string): string {
  return baseSlugify(value, 'shared');
}

function titleCase(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function loadStrataConfig(repoRoot: string, diagnostics: Diagnostic[]): StrataConfig | null {
  const cfgPath = path.join(repoRoot, 'strata.config.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as StrataConfig;
  } catch (err) {
    diagnostics.push({
      severity: 'warning',
      code: 'CONFIG_PARSE_ERROR',
      message: `Failed to parse strata.config.json: ${err instanceof Error ? err.message : String(err)}`,
      sourceRef: { file: 'strata.config.json', startLine: 1, endLine: 1 },
    });
    return null;
  }
}

function routeToCapabilityKey(routePath: string): string {
  const segments = routePath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  let idx = 0;
  while (idx < segments.length && /^(api|v\d+)$/i.test(segments[idx] ?? '')) {
    idx++;
  }
  const primary = segments[idx];
  if (!primary || primary.startsWith('[') || primary.startsWith(':') || primary.startsWith('{')) {
    return 'home';
  }
  return slugify(primary);
}

export function groupCapabilities(
  repoRoot: string,
  systemId: string,
  nodes: GraphNode[],
  edges: GraphEdge[],
  diagnostics: Diagnostic[],
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const config = loadStrataConfig(repoRoot, diagnostics);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // Only group L4 behavioral/structural units (keep db_entity under ORM seam and seam contracts under OpenAPI seam)
  const groupableL4 = nodes.filter(
    (n) => n.abstractionLevel === 'L4' && n.kind !== 'db_entity' && n.kind !== 'seam',
  );
  if (groupableL4.length === 0) {
    return { nodes, edges };
  }

  const assignedCap = new Map<string, string>();
  const capDisplayName = new Map<string, string>();

  // 1. Apply explicit strata.config.json overrides first
  if (config?.capabilities) {
    for (const [key, override] of Object.entries(config.capabilities)) {
      const slug = slugify(key);
      if (override.name) capDisplayName.set(slug, override.name);
      const patterns = override.match ?? [];
      for (const node of groupableL4) {
        if (assignedCap.has(node.id)) continue;
        const haystack = `${node.name} ${node.contract.path ?? ''} ${node.sourceRefs.map((r) => r.file).join(' ')}`.toLowerCase();
        if (patterns.some((p) => haystack.includes(p.toLowerCase()))) {
          assignedCap.set(node.id, slug);
        }
      }
    }
  }

  // 2. Primary anchor: route namespace for ui_route and api_endpoint
  for (const node of groupableL4) {
    if (assignedCap.has(node.id)) continue;
    if (node.contract.path) {
      assignedCap.set(node.id, routeToCapabilityKey(node.contract.path));
    }
  }

  // Build caller & entity-touch indexes for secondary anchoring
  const incomingCallers = new Map<string, Set<string>>();
  const primaryEntityTouch = new Map<string, string>();

  for (const edge of edges) {
    if (edge.kind === 'CALLS_INTERNAL' || edge.kind === 'CALLS_HTTP') {
      const set = incomingCallers.get(edge.target) ?? new Set<string>();
      set.add(edge.source);
      incomingCallers.set(edge.target, set);
    }
    if (edge.kind === 'WRITES_ENTITY' || edge.kind === 'READS_ENTITY') {
      const tgt = nodeById.get(edge.target);
      if (tgt && tgt.kind === 'db_entity') {
        // Prefer WRITES_ENTITY over READS_ENTITY
        if (!primaryEntityTouch.has(edge.source) || edge.kind === 'WRITES_ENTITY') {
          primaryEntityTouch.set(edge.source, slugify(tgt.name));
        }
      }
    }
  }

  // 3. Secondary anchor via bounded fixed-point propagation (order-independent) + Shared Kernel detection
  const maxPasses = Math.max(1, groupableL4.length);
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    for (const node of groupableL4) {
      if (assignedCap.has(node.id)) continue;
      const callers = incomingCallers.get(node.id);
      if (callers && callers.size > 0) {
        const callerCaps = new Set<string>();
        for (const cId of callers) {
          const cap = assignedCap.get(cId);
          if (cap && cap !== 'shared' && cap !== 'shared-kernel') {
            callerCaps.add(cap);
          }
        }
        if (callerCaps.size >= 3) {
          assignedCap.set(node.id, 'shared-kernel');
          capDisplayName.set('shared-kernel', 'Shared Kernel');
          changed = true;
          continue;
        }
        if (callerCaps.size > 0) {
          const sortedCaps = Array.from(callerCaps).sort(compareCodeUnits);
          assignedCap.set(node.id, sortedCaps[0]!);
          changed = true;
          continue;
        }
      }
    }
    if (!changed) break;
  }

  // Final pass: promote already-anchored nodes referenced by 3+ distinct capabilities to Shared Kernel,
  // and assign remaining unanchored nodes by primary entity touch or 'shared'.
  for (const node of groupableL4) {
    const callers = incomingCallers.get(node.id);
    if (callers && callers.size > 0) {
      const callerCaps = new Set<string>();
      for (const cId of callers) {
        const cap = assignedCap.get(cId);
        if (cap && cap !== 'shared' && cap !== 'shared-kernel') {
          callerCaps.add(cap);
        }
      }
      if (callerCaps.size >= 3) {
        assignedCap.set(node.id, 'shared-kernel');
        capDisplayName.set('shared-kernel', 'Shared Kernel');
        continue;
      }
    }

    if (!assignedCap.has(node.id)) {
      const entityCap = primaryEntityTouch.get(node.id);
      if (entityCap) {
        assignedCap.set(node.id, entityCap);
      } else {
        assignedCap.set(node.id, 'shared');
        capDisplayName.set('shared', 'Shared');
      }
    }
  }

  // 4. Create L3 capability nodes and re-parent L4 nodes without mutating inputs
  const capMembers = new Map<string, GraphNode[]>();
  const reParentMap = new Map<string, string>();
  for (const node of groupableL4) {
    const capKey = assignedCap.get(node.id) ?? 'shared';
    const list = capMembers.get(capKey) ?? [];
    list.push(node);
    capMembers.set(capKey, list);
  }

  const outNodes: GraphNode[] = [];
  const groupableIds = new Set(groupableL4.map((n) => n.id));
  // Remove old CONTAINS edges targeting groupable L4 nodes
  const outEdges: GraphEdge[] = edges.filter(
    (e) => !(e.kind === 'CONTAINS' && groupableIds.has(e.target)),
  );

  for (const [capKey, members] of Array.from(capMembers.entries()).sort((a, b) => compareCodeUnits(a[0], b[0]))) {
    const capId = `l3:capability:${capKey}`;
    const displayName = capDisplayName.get(capKey) ?? titleCase(capKey);

    // Choose L2 parent by majority of members' original L2 parents
    const parentCounts = new Map<string, number>();
    for (const m of members) {
      if (m.parentId) {
        parentCounts.set(m.parentId, (parentCounts.get(m.parentId) ?? 0) + 1);
      }
    }
    let l2ParentId = systemId;
    let bestCount = -1;
    for (const [pid, count] of Array.from(parentCounts.entries()).sort((a, b) => compareCodeUnits(a[0], b[0]))) {
      if (count > bestCount || (count === bestCount && pid === 'l2:container:server-api')) {
        bestCount = count;
        l2ParentId = pid;
      }
    }

    const capNode: GraphNode = {
      id: capId,
      name: displayName,
      abstractionLevel: 'L3',
      kind: 'capability',
      parentId: l2ParentId,
      contract: {
        summary: `Domain capability grouping ${members.length} unit${members.length === 1 ? '' : 's'}`,
      },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: [],
    };
    outNodes.push(capNode);
    outEdges.push({
      id: `edge:${l2ParentId}->${capId}:CONTAINS`,
      source: l2ParentId,
      target: capId,
      kind: 'CONTAINS',
    });

    for (const member of members) {
      reParentMap.set(member.id, capId);
      outEdges.push({
        id: `edge:${capId}->${member.id}:CONTAINS`,
        source: capId,
        target: member.id,
        kind: 'CONTAINS',
      });
    }
  }

  const finalNodes: GraphNode[] = [
    ...nodes.map((n) => {
      const nextParent = reParentMap.get(n.id);
      return nextParent ? { ...n, parentId: nextParent } : n;
    }),
    ...outNodes,
  ];

  return { nodes: finalNodes, edges: outEdges };
}
