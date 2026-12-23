import fs from 'node:fs';
import path from 'node:path';
import type { StrataGraph } from './ir.js';
import { extractInfra } from './extractors/infra.js';
import { extractPrisma } from './extractors/prisma.js';
import { extractTypeScript } from './extractors/typescript.js';
import { extractDotNet } from './extractors/dotnet.js';
import { extractOpenApi } from './extractors/openapi.js';
import { enrichRulesAndVerification } from './extractors/rules-and-tests.js';
import { stitchCrossLanguageSeams } from './stitcher.js';
import { groupCapabilities } from './grouping.js';
import { rollupEdges } from './rollup.js';
import { normalizeGraph } from './serializer.js';

export function analyzeRepository(repoPath: string): StrataGraph {
  const resolvedRoot = path.resolve(repoPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedRoot);
  } catch {
    throw new Error(`Repository path does not exist: ${repoPath}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Repository path is not a directory: ${repoPath}`);
  }
  const repoName = path.basename(resolvedRoot);
  const rootId = 'l1:system:root';

  const infra = extractInfra(resolvedRoot, repoName, rootId);
  const prisma = extractPrisma(resolvedRoot, rootId, infra.nodes);
  const tsResult = extractTypeScript(resolvedRoot, rootId, prisma.entitiesByClientKey);
  const dotnet = extractDotNet(resolvedRoot, rootId, [...infra.nodes, ...prisma.nodes]);
  const openapi = extractOpenApi(resolvedRoot, rootId);

  const combinedNodes = [
    ...infra.nodes,
    ...prisma.nodes,
    ...tsResult.nodes,
    ...dotnet.nodes,
    ...openapi.nodes,
  ];
  const combinedEdges = [
    ...infra.edges,
    ...prisma.edges,
    ...tsResult.edges,
    ...dotnet.edges,
    ...openapi.edges,
  ];
  const diagnostics = [
    ...infra.diagnostics,
    ...prisma.diagnostics,
    ...tsResult.diagnostics,
    ...dotnet.diagnostics,
    ...openapi.diagnostics,
  ];

  const stitchedEdges = stitchCrossLanguageSeams(
    combinedNodes,
    combinedEdges,
    openapi.operations,
    tsResult.httpCalls,
    diagnostics,
  );

  const grouped = groupCapabilities(resolvedRoot, rootId, combinedNodes, stitchedEdges, diagnostics);
  const enriched = enrichRulesAndVerification(resolvedRoot, rootId, grouped.nodes, grouped.edges);
  const rolledEdges = rollupEdges(enriched.nodes, enriched.edges);

  return normalizeGraph({
    schemaVersion: '1.0.0',
    repoName,
    rootId,
    nodes: enriched.nodes,
    edges: rolledEdges,
    diagnostics,
  });
}
