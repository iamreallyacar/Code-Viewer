import fs from 'node:fs';
import path from 'node:path';
import {
  emptyMetrics,
  emptySideEffects,
  type GraphEdge,
  type GraphNode,
} from '../ir.js';
import { compareCodeUnits, relPath, SKIP_DIRS, slugify } from '../utils.js';

export type TestCategory = 'unit' | 'integration' | 'e2e';

function stripExtension(filePath: string): string {
  return filePath.replace(/\.(ts|tsx|js|jsx|mjs|cjs|cs)$/i, '');
}

function stripCommentsAndStrings(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '""')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

export function computeBranchDensity(source: string): number {
  const cleaned = stripCommentsAndStrings(source);
  const patterns: RegExp[] = [
    /\bif\s*\(/g,
    /\bcase\s+[^:]+:/g,
    /\bcatch\s*(?:\(|\{)/g,
    /\bthrow\b/g,
    /&&/g,
    /\|\|/g,
    /\?\?/g,
    /\?(?![.?])/g,
  ];

  let count = 0;
  for (const pattern of patterns) {
    const matches = cleaned.match(pattern);
    if (matches) count += matches.length;
  }
  return count;
}

function discoverTestFiles(repoRoot: string): string[] {
  const results: string[] = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const rel = relPath(repoRoot, fullPath);
        const name = entry.name;
        const isJsTest = /\.(test|spec)\.(ts|tsx|js|jsx|mjs)$/.test(name);
        const isCsTest = /(Tests|Test|Specs)\.cs$/.test(name);
        const isE2eFile =
          /(^|\/)(e2e|playwright)\//i.test(rel) &&
          /\.(ts|tsx|js|jsx)$/.test(name) &&
          !/\.config\.(ts|js|mjs|cjs)$/.test(name);

        if (isJsTest || isCsTest || isE2eFile) {
          results.push(fullPath);
        }
      }
    }
  }

  walk(repoRoot);
  return results.sort(compareCodeUnits);
}

export function classifyTestFile(relFile: string, content: string): TestCategory {
  if (
    /(^|\/)(e2e|playwright)\//i.test(relFile) ||
    /@playwright\/test|page\.goto\s*\(|cy\.visit\s*\(/.test(content)
  ) {
    return 'e2e';
  }
  if (
    /(^|\/)integration\//i.test(relFile) ||
    /Testcontainers|WebApplicationFactory|supertest|IntegrationTest/i.test(content)
  ) {
    return 'integration';
  }
  return 'unit';
}

function extractRelativeImportTargets(repoRoot: string, absTestFile: string, content: string): Set<string> {
  const targets = new Set<string>();
  const dir = path.dirname(absTestFile);
  const importRe = /(?:from\s+['"](\.[^'"]+)['"]|require\(\s*['"](\.[^'"]+)['"]\s*\))/g;
  let match: RegExpExecArray | null;
  while ((match = importRe.exec(content)) !== null) {
    const spec = match[1] ?? match[2];
    if (!spec) continue;
    const resolved = relPath(repoRoot, path.resolve(dir, spec));
    targets.add(stripExtension(resolved));
    targets.add(stripExtension(resolved).replace(/\/index$/, ''));
  }
  return targets;
}

function normalizeRouteLiteral(route: string): string {
  return route
    .replace(/\[([^\]]+)\]/g, ':param')
    .replace(/\{([^}]+)\}/g, ':param')
    .replace(/:[a-zA-Z0-9_]+/g, ':param')
    .replace(/\/+$/, '') || '/';
}

function isProductionTarget(node: GraphNode): boolean {
  return (
    node.abstractionLevel === 'L4' ||
    node.kind === 'api_endpoint' ||
    node.kind === 'ui_route' ||
    node.kind === 'service' ||
    node.kind === 'rule_validator' ||
    node.kind === 'db_entity'
  );
}

export function enrichRulesAndVerification(
  repoRoot: string,
  rootId: string,
  inputNodes: GraphNode[],
  inputEdges: GraphEdge[],
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes = inputNodes.map((n) => ({
    ...n,
    metrics: { ...n.metrics },
  }));
  const edges = [...inputEdges];

  const fileLinesCache = new Map<string, string[] | null>();
  function readLines(relFile: string): string[] | null {
    if (fileLinesCache.has(relFile)) {
      return fileLinesCache.get(relFile) ?? null;
    }
    const abs = path.join(repoRoot, relFile);
    try {
      const content = fs.readFileSync(abs, 'utf8');
      const lines = content.split(/\r?\n/);
      fileLinesCache.set(relFile, lines);
      return lines;
    } catch {
      fileLinesCache.set(relFile, null);
      return null;
    }
  }

  // 1. Static Rule-Density (branch / guard-clause complexity) scoring for nodes with sourceRefs
  for (const node of nodes) {
    if (node.sourceRefs.length === 0) continue;
    if (node.abstractionLevel !== 'L4') continue;

    let totalBranches = 0;
    for (const ref of node.sourceRefs) {
      if (!/\.(ts|tsx|js|jsx|mjs|cjs|cs)$/i.test(ref.file)) continue;
      const lines = readLines(ref.file);
      if (!lines) continue;
      const start = Math.max(0, ref.startLine - 1);
      const end = Math.min(lines.length, Math.max(ref.endLine, ref.startLine));
      const slice = lines.slice(start, end).join('\n');
      totalBranches += computeBranchDensity(slice);
    }
    node.metrics.branchDensity = totalBranches;
  }

  // 2. Static Test File Indexing -> TESTS edges
  const testFiles = discoverTestFiles(repoRoot);
  const productionTargets = nodes.filter(isProductionTarget);

  // Precompute matchers per production target
  const targetMatchers = productionTargets.map((node) => {
    const fileKeys = new Set(
      node.sourceRefs.map((ref) => stripExtension(ref.file).replace(/\/index$/, '')),
    );
    const symbols = new Set<string>();
    if (/^[A-Za-z_][A-Za-z0-9_]{3,}$/.test(node.name)) {
      symbols.add(node.name);
    }
    for (const exp of node.contract.exports ?? []) {
      const clean = exp.split('(')[0]?.trim() ?? '';
      if (/^[A-Za-z_][A-Za-z0-9_]{3,}$/.test(clean)) {
        symbols.add(clean);
      }
    }
    const routePath =
      node.contract.path && node.contract.path.length >= 2 && node.contract.path !== '/'
        ? normalizeRouteLiteral(node.contract.path)
        : null;

    return { node, fileKeys, symbols, routePath };
  });

  if (testFiles.length > 0) {
    const testContainerId = 'l2:container:test-suite';
    nodes.push({
      id: testContainerId,
      name: 'Test Suite',
      abstractionLevel: 'L2',
      kind: 'container',
      parentId: rootId,
      contract: {
        summary: `${testFiles.length} static test file${testFiles.length === 1 ? '' : 's'}`,
        protocol: 'tests',
      },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: [],
    });
    edges.push({
      id: `edge:${rootId}->${testContainerId}:CONTAINS`,
      source: rootId,
      target: testContainerId,
      kind: 'CONTAINS',
    });

    for (const absTestFile of testFiles) {
      const rel = relPath(repoRoot, absTestFile);
      let content = '';
      try {
        content = fs.readFileSync(absTestFile, 'utf8');
      } catch {
        continue;
      }
      const lineCount = content.split(/\r?\n/).length;
      const category = classifyTestFile(rel, content);
      const testNodeId = `l4:test:${slugify(rel)}`;
      const testName = path.basename(rel);

      nodes.push({
        id: testNodeId,
        name: testName,
        abstractionLevel: 'L4',
        kind: 'seam',
        parentId: testContainerId,
        contract: {
          summary: `${category.toUpperCase()} test suite`,
          protocol: `test:${category}`,
        },
        sideEffects: emptySideEffects(),
        metrics: emptyMetrics(),
        sourceRefs: [{ file: rel, startLine: 1, endLine: lineCount }],
      });
      edges.push({
        id: `edge:${testContainerId}->${testNodeId}:CONTAINS`,
        source: testContainerId,
        target: testNodeId,
        kind: 'CONTAINS',
      });

      const importedTargets = extractRelativeImportTargets(repoRoot, absTestFile, content);
      const tokenSet = new Set<string>(content.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);

      for (const matcher of targetMatchers) {
        let matched = false;

        // Match 1: Relative import path match
        for (const fk of matcher.fileKeys) {
          if (importedTargets.has(fk)) {
            matched = true;
            break;
          }
        }

        // Match 2: Route path literal match (E2E / API tests) with boundary check
        // Exclude generic prefixes like /api or /v1 that cause false-positive matches.
        if (!matched && matcher.routePath) {
          const literalPrefix = (matcher.routePath.split('/:param')[0] ?? matcher.routePath).replace(/\/+$/, '');
          const segments = literalPrefix.split('/').filter(Boolean);
          const isGenericPrefix =
            segments.length === 0 ||
            (segments.length === 1 && /^(api|v\d+)$/i.test(segments[0]!)) ||
            (segments.length === 2 && /^api$/i.test(segments[0]!) && /^v\d+$/i.test(segments[1]!));
          if (!isGenericPrefix && literalPrefix.length >= 2) {
            const escaped = literalPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const boundaryRe = new RegExp(`(?<=^|['"\`\\s(/])${escaped}(?=$|['"\`\\s/?#)])`);
            if (boundaryRe.test(content)) {
              matched = true;
            }
          }
        }

        // Match 3: Symbol / export identifier reference (O(1) Set lookup)
        if (!matched) {
          for (const sym of matcher.symbols) {
            if (tokenSet.has(sym)) {
              matched = true;
              break;
            }
          }
        }

        if (matched) {
          edges.push({
            id: `edge:${testNodeId}->${matcher.node.id}:TESTS`,
            source: testNodeId,
            target: matcher.node.id,
            kind: 'TESTS',
            label: category,
          });
        }
      }
    }
  }

  // 3. Roll up branchDensity (max of descendants) and testTouchCount (distinct test nodes) to ancestors
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const directTestsByNode = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.kind !== 'TESTS') continue;
    const set = directTestsByNode.get(edge.target) ?? new Set<string>();
    set.add(edge.source);
    directTestsByNode.set(edge.target, set);
  }

  const rolledTestsByNode = new Map<string, Set<string>>();
  for (const node of nodes) {
    const direct = directTestsByNode.get(node.id);
    if (!direct || direct.size === 0) continue;

    let current: GraphNode | undefined = node;
    const visited = new Set<string>();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      const set = rolledTestsByNode.get(current.id) ?? new Set<string>();
      for (const testId of direct) {
        set.add(testId);
      }
      rolledTestsByNode.set(current.id, set);
      current = current.parentId ? nodeById.get(current.parentId) : undefined;
    }
  }

  for (const node of nodes) {
    node.metrics.testTouchCount = rolledTestsByNode.get(node.id)?.size ?? 0;
  }

  // Propagate max branchDensity upward from L4 -> L3 -> L2 -> L1
  for (const node of nodes) {
    if (node.metrics.branchDensity <= 0) continue;
    let current = node.parentId ? nodeById.get(node.parentId) : undefined;
    const visited = new Set<string>([node.id]);
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      if (node.metrics.branchDensity > current.metrics.branchDensity) {
        current.metrics.branchDensity = node.metrics.branchDensity;
      }
      current = current.parentId ? nodeById.get(current.parentId) : undefined;
    }
  }

  return { nodes, edges };
}
