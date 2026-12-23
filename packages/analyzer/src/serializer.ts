import type {
  Diagnostic,
  GraphEdge,
  GraphNode,
  NodeContract,
  SideEffects,
  SourceRef,
  StrataGraph,
} from './ir.js';

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values: string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  return Array.from(new Set(values)).sort(compareCodeUnits);
}

function sortSourceRefs(refs: SourceRef[]): SourceRef[] {
  const seen = new Set<string>();
  const deduped: SourceRef[] = [];
  for (const ref of refs) {
    const key = `${ref.file}:${ref.startLine}:${ref.endLine}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push({
        file: ref.file,
        startLine: ref.startLine,
        endLine: ref.endLine,
      });
    }
  }
  return deduped.sort((a, b) => {
    const fileCmp = compareCodeUnits(a.file, b.file);
    if (fileCmp !== 0) return fileCmp;
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    return a.endLine - b.endLine;
  });
}

function normalizeContract(contract: NodeContract): NodeContract {
  const out: NodeContract = {};
  if (contract.summary !== undefined) out.summary = contract.summary;
  if (contract.protocol !== undefined) out.protocol = contract.protocol;
  if (contract.method !== undefined) out.method = contract.method;
  if (contract.path !== undefined) out.path = contract.path;
  if (contract.auth && contract.auth.length > 0) out.auth = uniqueSorted(contract.auth);
  if (contract.inputs && contract.inputs.length > 0) out.inputs = uniqueSorted(contract.inputs);
  if (contract.outputs && contract.outputs.length > 0) out.outputs = uniqueSorted(contract.outputs);
  if (contract.fields && contract.fields.length > 0) out.fields = uniqueSorted(contract.fields);
  if (contract.envVars && contract.envVars.length > 0) out.envVars = uniqueSorted(contract.envVars);
  if (contract.exports && contract.exports.length > 0) out.exports = uniqueSorted(contract.exports);
  if (contract.dependencies && contract.dependencies.length > 0) {
    out.dependencies = uniqueSorted(contract.dependencies);
  }
  return out;
}

function normalizeSideEffects(sideEffects: SideEffects): SideEffects {
  return {
    readsDb: uniqueSorted(sideEffects.readsDb),
    writesDb: uniqueSorted(sideEffects.writesDb),
    callsExternal: uniqueSorted(sideEffects.callsExternal),
    readsEnv: uniqueSorted(sideEffects.readsEnv),
    mutatesState: uniqueSorted(sideEffects.mutatesState),
  };
}

export function normalizeGraph(graph: StrataGraph): StrataGraph {
  const nodeMap = new Map<string, GraphNode>();
  for (const node of graph.nodes) {
    nodeMap.set(node.id, {
      ...node,
      contract: normalizeContract(node.contract),
      sideEffects: normalizeSideEffects(node.sideEffects),
      metrics: { ...node.metrics, fanIn: 0, fanOut: 0 },
      sourceRefs: sortSourceRefs(node.sourceRefs),
    });
  }

  const edgeMap = new Map<string, GraphEdge>();
  for (const edge of graph.edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue;
    const normalizedEdge: GraphEdge = {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      kind: edge.kind,
    };
    if (edge.label !== undefined) normalizedEdge.label = edge.label;
    if (edge.aggregatedCount !== undefined) normalizedEdge.aggregatedCount = edge.aggregatedCount;
    edgeMap.set(edge.id, normalizedEdge);
  }

  const edges = Array.from(edgeMap.values()).sort((a, b) => compareCodeUnits(a.id, b.id));

  for (const edge of edges) {
    if (edge.kind === 'CONTAINS') continue;
    const src = nodeMap.get(edge.source);
    const tgt = nodeMap.get(edge.target);
    if (src) src.metrics.fanOut += 1;
    if (tgt) tgt.metrics.fanIn += 1;
  }

  const nodes = Array.from(nodeMap.values()).sort((a, b) => compareCodeUnits(a.id, b.id));

  const diagnostics: Diagnostic[] = [...graph.diagnostics].sort((a, b) => {
    const codeCmp = compareCodeUnits(a.code, b.code);
    if (codeCmp !== 0) return codeCmp;
    return compareCodeUnits(a.message, b.message);
  });

  return {
    schemaVersion: graph.schemaVersion,
    repoName: graph.repoName,
    rootId: graph.rootId,
    nodes,
    edges,
    diagnostics,
  };
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareCodeUnits)) {
      const v = record[key];
      if (v !== undefined) {
        sorted[key] = canonicalizeValue(v);
      }
    }
    return sorted;
  }
  return value;
}

export function serializeGraph(graph: StrataGraph): string {
  const normalized = normalizeGraph(graph);
  const canonical = canonicalizeValue(normalized);
  return `${JSON.stringify(canonical, null, 2)}\n`;
}
