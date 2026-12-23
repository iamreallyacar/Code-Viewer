import type { Diagnostic, GraphEdge, GraphNode, SourceRef } from './ir.js';
import type { OpenApiOperationInfo } from './extractors/openapi.js';

export interface FrontendHttpCall {
  sourceNodeId: string;
  method: string;
  path: string;
  sourceRef: SourceRef;
}

export function normalizeCanonicalRoute(rawPath: string): string {
  // Strip origin if full URL (e.g. https://localhost:5000/api/v1/lots -> /api/v1/lots)
  let cleaned = rawPath.replace(/^https?:\/\/[^/]+/i, '');
  // Strip query string and hash
  cleaned = cleaned.split('?')[0]?.split('#')[0] ?? cleaned;
  // Normalize parameter placeholders: [id], [...slug], {id}, {id:guid}, :id, ${id} -> :param
  cleaned = cleaned
    .replace(/\$\{[^}]+\}/g, ':param')
    .replace(/\[\.\.\.[^\]]+\]/g, ':param')
    .replace(/\[[^\]]+\]/g, ':param')
    .replace(/\{[^}]+\}/g, ':param')
    .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, ':param')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');

  if (!cleaned.startsWith('/')) cleaned = '/' + cleaned;
  return cleaned.toLowerCase();
}

function makeEdge(source: string, target: string, kind: GraphEdge['kind'], label?: string): GraphEdge {
  const id = `edge:${source}->${target}:${kind}`;
  return label ? { id, source, target, kind, label } : { id, source, target, kind };
}

export function stitchCrossLanguageSeams(
  nodes: GraphNode[],
  edges: GraphEdge[],
  openApiOps: OpenApiOperationInfo[],
  frontendCalls: FrontendHttpCall[],
  diagnostics: Diagnostic[],
): GraphEdge[] {
  const outEdges = new Map<string, GraphEdge>(edges.map((e) => [e.id, e]));
  const addEdge = (edge: GraphEdge): void => {
    if (!outEdges.has(edge.id)) outEdges.set(edge.id, edge);
  };

  // Index backend api_endpoint nodes by normalized route
  const endpointsByRoute = new Map<string, GraphNode[]>();
  const allApiEndpoints: GraphNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'api_endpoint' && node.contract.path) {
      allApiEndpoints.push(node);
      const norm = normalizeCanonicalRoute(node.contract.path);
      const list = endpointsByRoute.get(norm) ?? [];
      list.push(node);
      endpointsByRoute.set(norm, list);
    }
  }

  // Index OpenAPI operations by normalized route
  const openApiByRoute = new Map<string, OpenApiOperationInfo[]>();
  for (const op of openApiOps) {
    const norm = normalizeCanonicalRoute(op.path);
    const list = openApiByRoute.get(norm) ?? [];
    list.push(op);
    openApiByRoute.set(norm, list);
  }

  // 1. Link OpenAPI operations <-> backend api_endpoints (IMPLEMENTS_CONTRACT)
  for (const op of openApiOps) {
    const norm = normalizeCanonicalRoute(op.path);
    const candidates = endpointsByRoute.get(norm) ?? [];
    const match = candidates.find(
      (ep) => (ep.contract.method ?? 'GET').toUpperCase() === op.method.toUpperCase(),
    );
    if (match) {
      addEdge(makeEdge(match.id, op.nodeId, 'IMPLEMENTS_CONTRACT', `${op.method} ${op.path}`));
    } else {
      diagnostics.push({
        severity: 'warning',
        code: 'UNIMPLEMENTED_OPENAPI_OPERATION',
        message: `OpenAPI operation ${op.method} ${op.path} has no matching backend endpoint`,
        sourceRef: op.sourceRef,
      });
    }
  }

  // 2. Link frontend HTTP calls -> OpenAPI contracts (CONSUMES_CONTRACT) and backend api_endpoints (CALLS_HTTP)
  const calledEndpointIds = new Set<string>();
  for (const existing of outEdges.values()) {
    if (existing.kind === 'CALLS_HTTP') {
      calledEndpointIds.add(existing.target);
    }
  }

  for (const call of frontendCalls) {
    const norm = normalizeCanonicalRoute(call.path);
    const verb = call.method.toUpperCase();

    const opCandidates = openApiByRoute.get(norm) ?? [];
    const matchedOp = opCandidates.find((op) => op.method.toUpperCase() === verb);

    const epCandidates = endpointsByRoute.get(norm) ?? [];
    const matchedEp =
      epCandidates.find((ep) => (ep.contract.method ?? 'GET').toUpperCase() === verb) ??
      (epCandidates.length === 1 ? epCandidates[0] : undefined);

    if (matchedOp) {
      addEdge(makeEdge(call.sourceNodeId, matchedOp.nodeId, 'CONSUMES_CONTRACT', `${verb} ${call.path}`));
    }
    if (matchedEp) {
      addEdge(makeEdge(call.sourceNodeId, matchedEp.id, 'CALLS_HTTP', `${verb} ${call.path}`));
      calledEndpointIds.add(matchedEp.id);
    }

    if (!matchedOp && !matchedEp) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNMATCHED_HTTP_CALL',
        message: `Frontend HTTP call ${verb} ${call.path} does not match any backend endpoint or OpenAPI operation`,
        sourceRef: call.sourceRef,
      });
    }
  }

  // 3. Surface orphaned backend endpoints when frontend calls exist in the repo
  if (frontendCalls.length > 0) {
    for (const ep of allApiEndpoints) {
      const p = (ep.contract.path ?? '').toLowerCase();
      if (p.includes('webhook') || p.includes('health')) continue;
      if (!calledEndpointIds.has(ep.id)) {
        diagnostics.push({
          severity: 'warning',
          code: 'ORPHANED_API_ENDPOINT',
          message: `Backend endpoint ${ep.contract.method ?? 'GET'} ${ep.contract.path} is not referenced by any frontend caller`,
          sourceRef: ep.sourceRefs[0],
        });
      }
    }
  }

  return Array.from(outEdges.values());
}
