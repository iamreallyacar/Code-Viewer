import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  emptyMetrics,
  emptySideEffects,
  type Diagnostic,
  type GraphEdge,
  type GraphNode,
  type SourceRef,
} from '../ir.js';

export interface OpenApiOperationInfo {
  nodeId: string;
  method: string;
  path: string;
  sourceRef: SourceRef;
}

export interface OpenApiExtractionResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: Diagnostic[];
  operations: OpenApiOperationInfo[];
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'bin',
  'obj',
  '.next',
  'coverage',
]);

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'root';
}

function relPath(repoRoot: string, absPath: string): string {
  return path.relative(repoRoot, absPath).split(path.sep).join('/');
}

function makeEdge(source: string, target: string, kind: GraphEdge['kind'], label?: string): GraphEdge {
  const id = `edge:${source}->${target}:${kind}`;
  return label ? { id, source, target, kind, label } : { id, source, target, kind };
}

function discoverOpenApiFiles(repoRoot: string): string[] {
  const results: string[] = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (
          (lower.endsWith('.json') || lower.endsWith('.yaml') || lower.endsWith('.yml')) &&
          !lower.includes('package-lock') &&
          !lower.includes('tsconfig')
        ) {
          // Scan up to 2 MB for openapi 3.x marker (handles long license/comment headers)
          try {
            const st = fs.statSync(fullPath);
            if (st.size <= 2 * 1024 * 1024) {
              const content = fs.readFileSync(fullPath, 'utf8');
              if (/["']?openapi["']?\s*:\s*["']?3\./i.test(content)) {
                results.push(fullPath);
              }
            }
          } catch {
            // ignore unreadable files
          }
        }
      }
    }
  }

  walk(repoRoot);
  return results.sort((a, b) => a.localeCompare(b));
}

interface RawOpenApiSpec {
  openapi?: string;
  info?: { title?: string; version?: string };
  paths?: Record<string, Record<string, unknown>>;
}

export function extractOpenApi(repoRoot: string, systemId: string): OpenApiExtractionResult {
  const specFiles = discoverOpenApiFiles(repoRoot);
  if (specFiles.length === 0) {
    return { nodes: [], edges: [], diagnostics: [], operations: [] };
  }

  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const diagnostics: Diagnostic[] = [];
  const operations: OpenApiOperationInfo[] = [];

  const seamId = 'l2:seam:openapi';
  const specRefs: SourceRef[] = [];
  const titles: string[] = [];

  for (const filePath of specFiles) {
    const rel = relPath(repoRoot, filePath);
    const raw = fs.readFileSync(filePath, 'utf8');
    let parsed: RawOpenApiSpec | null = null;
    try {
      parsed = filePath.endsWith('.json')
        ? (JSON.parse(raw) as RawOpenApiSpec)
        : (parseYaml(raw) as RawOpenApiSpec);
    } catch (err) {
      diagnostics.push({
        severity: 'warning',
        code: 'OPENAPI_PARSE_ERROR',
        message: `Failed to parse OpenAPI spec ${rel}: ${err instanceof Error ? err.message : String(err)}`,
        sourceRef: { file: rel, startLine: 1, endLine: 1 },
      });
      continue;
    }

    if (!parsed || typeof parsed !== 'object' || !parsed.paths || typeof parsed.paths !== 'object' || Array.isArray(parsed.paths)) {
      diagnostics.push({
        severity: 'warning',
        code: 'OPENAPI_PARSE_ERROR',
        message: `OpenAPI spec ${rel} is missing a valid paths object`,
        sourceRef: { file: rel, startLine: 1, endLine: 1 },
      });
      continue;
    }

    specRefs.push({ file: rel, startLine: 1, endLine: raw.split(/\r?\n/).length });
    if (parsed.info?.title) titles.push(parsed.info.title);

    for (const [routePath, pathItem] of Object.entries(parsed.paths).sort((a, b) => a[0].localeCompare(b[0]))) {
      if (!pathItem || typeof pathItem !== 'object') continue;
      for (const methodKey of HTTP_METHODS) {
        const op = pathItem[methodKey] as Record<string, unknown> | undefined;
        if (!op || typeof op !== 'object') continue;

        const verb = methodKey.toUpperCase();
        let h = 2166136261 >>> 0;
        for (let i = 0; i < routePath.length; i++) {
          h ^= routePath.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        const routeHash = (h >>> 0).toString(36).slice(0, 6);
        const nodeId = `l4:contract:${methodKey}-${slugify(routePath)}-${routeHash}`;
        const sourceRef: SourceRef = { file: rel, startLine: 1, endLine: 1 };

        const inputs: string[] = [];
        if (Array.isArray(op.parameters)) {
          for (const p of op.parameters) {
            if (p && typeof p === 'object' && 'name' in p && typeof p.name === 'string') {
              const loc = 'in' in p && typeof p.in === 'string' ? ` (${p.in})` : '';
              inputs.push(`${p.name}${loc}`);
            }
          }
        }
        if (op.requestBody && typeof op.requestBody === 'object') {
          inputs.push('requestBody');
        }

        const outputs: string[] = [];
        if (op.responses && typeof op.responses === 'object') {
          for (const code of Object.keys(op.responses).sort((a, b) => a.localeCompare(b))) {
            outputs.push(`HTTP ${code}`);
          }
        }

        const opSummary =
          (typeof op.summary === 'string' && op.summary) ||
          (typeof op.operationId === 'string' && op.operationId) ||
          `OpenAPI ${verb} ${routePath}`;

        if (!nodes.has(nodeId)) {
          nodes.set(nodeId, {
            id: nodeId,
            name: `${verb} ${routePath}`,
            abstractionLevel: 'L4',
            kind: 'seam',
            parentId: seamId,
            contract: {
              summary: opSummary,
              protocol: 'OpenAPI 3.x',
              method: verb,
              path: routePath,
              inputs: inputs.length > 0 ? inputs : undefined,
              outputs: outputs.length > 0 ? outputs : undefined,
            },
            sideEffects: emptySideEffects(),
            metrics: emptyMetrics(),
            sourceRefs: [sourceRef],
          });
          edges.set(`edge:${seamId}->${nodeId}:CONTAINS`, makeEdge(seamId, nodeId, 'CONTAINS'));
          operations.push({ nodeId, method: verb, path: routePath, sourceRef });
        }
      }
    }
  }

  if (operations.length > 0) {
    nodes.set(seamId, {
      id: seamId,
      name: titles.length > 0 ? `OpenAPI Contract (${titles[0]})` : 'OpenAPI Contract Seam',
      abstractionLevel: 'L2',
      kind: 'seam',
      parentId: systemId,
      contract: {
        summary: `OpenAPI 3.x boundary contract (${operations.length} operation${operations.length === 1 ? '' : 's'})`,
        protocol: 'OpenAPI 3.x',
      },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: specRefs,
    });
    edges.set(`edge:${systemId}->${seamId}:CONTAINS`, makeEdge(systemId, seamId, 'CONTAINS'));
  }

  return {
    nodes: Array.from(nodes.values()),
    edges: Array.from(edges.values()),
    diagnostics,
    operations,
  };
}
