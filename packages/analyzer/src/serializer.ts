import type {
  Diagnostic,
  GraphEdge,
  GraphNode,
  NodeContract,
  SideEffects,
  SourceRef,
  StrataGraph,
} from './ir.js';
import { compareCodeUnits } from './utils.js';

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

function mergeNodeContracts(existing: NodeContract, incoming: NodeContract): NodeContract {
  const merged: NodeContract = { ...existing };
  if (!merged.summary && incoming.summary) merged.summary = incoming.summary;
  if (!merged.protocol && incoming.protocol) merged.protocol = incoming.protocol;
  if (!merged.method && incoming.method) merged.method = incoming.method;
  if (!merged.path && incoming.path) merged.path = incoming.path;
  const mergeList = (a?: string[], b?: string[]): string[] | undefined => {
    const combined = [...(a ?? []), ...(b ?? [])];
    return combined.length > 0 ? uniqueSorted(combined) : undefined;
  };
  const auth = mergeList(existing.auth, incoming.auth);
  if (auth) merged.auth = auth;
  const inputs = mergeList(existing.inputs, incoming.inputs);
  if (inputs) merged.inputs = inputs;
  const outputs = mergeList(existing.outputs, incoming.outputs);
  if (outputs) merged.outputs = outputs;
  const fields = mergeList(existing.fields, incoming.fields);
  if (fields) merged.fields = fields;
  const envVars = mergeList(existing.envVars, incoming.envVars);
  if (envVars) merged.envVars = envVars;
  const exports = mergeList(existing.exports, incoming.exports);
  if (exports) merged.exports = exports;
  const dependencies = mergeList(existing.dependencies, incoming.dependencies);
  if (dependencies) merged.dependencies = dependencies;
  return merged;
}

function mergeSideEffects(existing: SideEffects, incoming: SideEffects): SideEffects {
  return {
    readsDb: uniqueSorted([...existing.readsDb, ...incoming.readsDb]),
    writesDb: uniqueSorted([...existing.writesDb, ...incoming.writesDb]),
    callsExternal: uniqueSorted([...existing.callsExternal, ...incoming.callsExternal]),
    readsEnv: uniqueSorted([...existing.readsEnv, ...incoming.readsEnv]),
    mutatesState: uniqueSorted([...existing.mutatesState, ...incoming.mutatesState]),
  };
}

export function normalizeGraph(graph: StrataGraph): StrataGraph {
  const nodeMap = new Map<string, GraphNode>();
  for (const node of graph.nodes) {
    const normalizedContract = normalizeContract(node.contract);
    const normalizedSideEffects = normalizeSideEffects(node.sideEffects);
    const normalizedRefs = sortSourceRefs(node.sourceRefs);
    const existing = nodeMap.get(node.id);
    if (existing) {
      nodeMap.set(node.id, {
        ...existing,
        parentId: existing.parentId ?? node.parentId,
        contract: mergeNodeContracts(existing.contract, normalizedContract),
        sideEffects: mergeSideEffects(existing.sideEffects, normalizedSideEffects),
        metrics: {
          fanIn: 0,
          fanOut: 0,
          branchDensity: Math.max(existing.metrics.branchDensity, node.metrics.branchDensity),
          testTouchCount: Math.max(existing.metrics.testTouchCount, node.metrics.testTouchCount),
        },
        sourceRefs: sortSourceRefs([...existing.sourceRefs, ...normalizedRefs]),
      });
    } else {
      nodeMap.set(node.id, {
        ...node,
        contract: normalizedContract,
        sideEffects: normalizedSideEffects,
        metrics: { ...node.metrics, fanIn: 0, fanOut: 0 },
        sourceRefs: normalizedRefs,
      });
    }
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
