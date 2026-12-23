import path from 'node:path';
import type { StrataGraph } from './ir.js';
import { extractInfra } from './extractors/infra.js';
import { normalizeGraph } from './serializer.js';

export function analyzeRepository(repoPath: string): StrataGraph {
  const resolvedRoot = path.resolve(repoPath);
  const repoName = path.basename(resolvedRoot);
  const rootId = 'l1:system:root';

  const infra = extractInfra(resolvedRoot, repoName, rootId);

  return normalizeGraph({
    schemaVersion: '1.0.0',
    repoName,
    rootId,
    nodes: infra.nodes,
    edges: infra.edges,
    diagnostics: infra.diagnostics,
  });
}
