import path from 'node:path';
import type { StrataGraph } from './ir.js';
import { extractInfra } from './extractors/infra.js';
import { extractPrisma } from './extractors/prisma.js';
import { extractTypeScript } from './extractors/typescript.js';
import { groupCapabilities } from './grouping.js';
import { rollupEdges } from './rollup.js';
import { normalizeGraph } from './serializer.js';

export function analyzeRepository(repoPath: string): StrataGraph {
  const resolvedRoot = path.resolve(repoPath);
  const repoName = path.basename(resolvedRoot);
  const rootId = 'l1:system:root';

  const infra = extractInfra(resolvedRoot, repoName, rootId);
  const prisma = extractPrisma(resolvedRoot, rootId, infra.nodes);
  const tsResult = extractTypeScript(resolvedRoot, rootId, prisma.entitiesByClientKey);

  const combinedNodes = [...infra.nodes, ...prisma.nodes, ...tsResult.nodes];
  const combinedEdges = [...infra.edges, ...prisma.edges, ...tsResult.edges];
  const diagnostics = [...infra.diagnostics, ...prisma.diagnostics, ...tsResult.diagnostics];

  const grouped = groupCapabilities(resolvedRoot, rootId, combinedNodes, combinedEdges, diagnostics);
  const rolledEdges = rollupEdges(grouped.nodes, grouped.edges);

  return normalizeGraph({
    schemaVersion: '1.0.0',
    repoName,
    rootId,
    nodes: grouped.nodes,
    edges: rolledEdges,
    diagnostics,
  });
}
