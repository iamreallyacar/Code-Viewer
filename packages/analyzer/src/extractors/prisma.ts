import fs from 'node:fs';
import path from 'node:path';
import {
  emptyMetrics,
  emptySideEffects,
  type Diagnostic,
  type GraphEdge,
  type GraphNode,
} from '../ir.js';

export interface PrismaEntityInfo {
  id: string;
  name: string;
  clientKey: string;
  enumFields: string[];
}

export interface PrismaExtractionResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: Diagnostic[];
  entitiesByClientKey: Map<string, PrismaEntityInfo>;
  ormSeamId: string | null;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', '.turbo']);

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unnamed';
}

function relPath(repoRoot: string, absPath: string): string {
  return path.relative(repoRoot, absPath).split(path.sep).join('/');
}

function makeEdge(source: string, target: string, kind: GraphEdge['kind'], label?: string): GraphEdge {
  const id = `edge:${source}->${target}:${kind}`;
  return label ? { id, source, target, kind, label } : { id, source, target, kind };
}

function discoverPrismaSchemas(repoRoot: string): string[] {
  const results: string[] = [];

  function walk(dir: string, depth: number): void {
    if (depth > 5) return;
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
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.prisma')) {
        results.push(fullPath);
      }
    }
  }

  walk(repoRoot, 0);
  return results.sort((a, b) => a.localeCompare(b));
}

function mapProviderToDatastore(provider: string): { id: string; name: string; protocol: string } | null {
  const lower = provider.toLowerCase();
  if (lower.includes('postgres')) return { id: 'l1:datastore:postgresql', name: 'PostgreSQL', protocol: 'PostgreSQL' };
  if (lower.includes('mysql')) return { id: 'l1:datastore:mysql', name: 'MySQL', protocol: 'MySQL' };
  if (lower.includes('sqlite')) return { id: 'l1:datastore:sqlite', name: 'SQLite', protocol: 'SQLite' };
  if (lower.includes('mongo')) return { id: 'l1:datastore:mongodb', name: 'MongoDB', protocol: 'MongoDB' };
  return null;
}

function toPrismaClientKey(modelName: string): string {
  if (!modelName) return '';
  return modelName.charAt(0).toLowerCase() + modelName.slice(1);
}

export function extractPrisma(
  repoRoot: string,
  systemId: string,
  existingNodes: GraphNode[],
): PrismaExtractionResult {
  const schemaPaths = discoverPrismaSchemas(repoRoot);
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const diagnostics: Diagnostic[] = [];
  const entitiesByClientKey = new Map<string, PrismaEntityInfo>();

  if (schemaPaths.length === 0) {
    return { nodes, edges, diagnostics, entitiesByClientKey, ormSeamId: null };
  }

  const ormSeamId = 'l2:seam:prisma-orm';
  const schemaRefs = schemaPaths.map((p) => {
    const raw = fs.readFileSync(p, 'utf8');
    return { file: relPath(repoRoot, p), startLine: 1, endLine: raw.split('\n').length };
  });

  nodes.push({
    id: ormSeamId,
    name: 'Prisma ORM',
    abstractionLevel: 'L2',
    kind: 'seam',
    parentId: systemId,
    contract: {
      summary: `Prisma schema layer (${schemaPaths.map((p) => relPath(repoRoot, p)).join(', ')})`,
      protocol: 'Prisma',
    },
    sideEffects: emptySideEffects(),
    metrics: emptyMetrics(),
    sourceRefs: schemaRefs,
  });
  edges.push(makeEdge(systemId, ormSeamId, 'CONTAINS'));

  const existingDatastoreByProtocol = new Map<string, string>();
  for (const n of existingNodes) {
    if (n.kind === 'datastore' && n.contract.protocol) {
      existingDatastoreByProtocol.set(n.contract.protocol, n.id);
    }
  }

  for (const schemaPath of schemaPaths) {
    const raw = fs.readFileSync(schemaPath, 'utf8');
    const lines = raw.split('\n');
    const rel = relPath(repoRoot, schemaPath);

    // 1. Collect enums
    const enums = new Map<string, string[]>();
    for (let i = 0; i < lines.length; i++) {
      const enumMatch = /^\s*enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(lines[i] ?? '');
      if (!enumMatch?.[1]) continue;
      const enumName = enumMatch[1];
      const values: string[] = [];
      let j = i + 1;
      while (j < lines.length && !(lines[j] ?? '').includes('}')) {
        const val = (lines[j] ?? '').replace(/\/\/.*$/, '').trim();
        if (val && /^[A-Za-z_][A-Za-z0-9_]*$/.test(val)) {
          values.push(val);
        }
        j++;
      }
      enums.set(enumName, values);
      i = j;
    }

    // 2. Collect datasource provider
    for (let i = 0; i < lines.length; i++) {
      const dsMatch = /^\s*datasource\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.exec(lines[i] ?? '');
      if (!dsMatch) continue;
      let j = i + 1;
      while (j < lines.length && !(lines[j] ?? '').includes('}')) {
        const provMatch = /^\s*provider\s*=\s*"([^"]+)"/.exec(lines[j] ?? '');
        if (provMatch?.[1]) {
          const ds = mapProviderToDatastore(provMatch[1]);
          if (ds) {
            const existingId = existingDatastoreByProtocol.get(ds.protocol);
            const targetDsId = existingId ?? ds.id;
            if (!existingId) {
              existingDatastoreByProtocol.set(ds.protocol, ds.id);
              nodes.push({
                id: ds.id,
                name: ds.name,
                abstractionLevel: 'L1',
                kind: 'datastore',
                parentId: null,
                contract: {
                  summary: `Datastore declared in ${rel} (${provMatch[1]})`,
                  protocol: ds.protocol,
                },
                sideEffects: emptySideEffects(),
                metrics: emptyMetrics(),
                sourceRefs: [{ file: rel, startLine: i + 1, endLine: j + 1 }],
              });
              edges.push(makeEdge(systemId, ds.id, 'READS_ENTITY', ds.protocol));
            }
            edges.push(makeEdge(ormSeamId, targetDsId, 'READS_ENTITY', ds.protocol));
          }
        }
        j++;
      }
      i = j;
    }

    // 3. Collect models
    for (let i = 0; i < lines.length; i++) {
      const modelMatch = /^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(lines[i] ?? '');
      if (!modelMatch?.[1]) continue;
      const modelName = modelMatch[1];
      const startLine = i + 1;
      const fields: string[] = [];
      const enumFields: string[] = [];
      let j = i + 1;
      while (j < lines.length && !(lines[j] ?? '').includes('}')) {
        const cleaned = (lines[j] ?? '').replace(/\/\/.*$/, '').trim();
        if (cleaned && !cleaned.startsWith('@@')) {
          const fieldMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_?[\]]*)(.*)$/.exec(cleaned);
          if (fieldMatch?.[1] && fieldMatch[2]) {
            const fieldName = fieldMatch[1];
            const rawType = fieldMatch[2];
            const baseType = rawType.replace(/[?[\]]/g, '');
            const attrs = fieldMatch[3] ?? '';
            const tags: string[] = [];
            if (attrs.includes('@id')) tags.push('PK');
            if (attrs.includes('@unique')) tags.push('UNIQUE');
            if (attrs.includes('@relation')) tags.push('FK');
            if (enums.has(baseType)) {
              enumFields.push(fieldName);
              const vals = enums.get(baseType) ?? [];
              tags.push(`enum(${vals.slice(0, 5).join('|')}${vals.length > 5 ? '|…' : ''})`);
            }
            const tagSuffix = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
            fields.push(`${fieldName}: ${rawType}${tagSuffix}`);
          }
        }
        j++;
      }
      const endLine = Math.min(j + 1, lines.length);
      const entityId = `l4:entity:${slugify(modelName)}`;
      const clientKey = toPrismaClientKey(modelName);

      entitiesByClientKey.set(clientKey, {
        id: entityId,
        name: modelName,
        clientKey,
        enumFields,
      });

      nodes.push({
        id: entityId,
        name: modelName,
        abstractionLevel: 'L4',
        kind: 'db_entity',
        parentId: ormSeamId,
        contract: {
          summary: `Prisma model ${modelName} (${fields.length} fields)`,
          fields,
        },
        sideEffects: emptySideEffects(),
        metrics: emptyMetrics(),
        sourceRefs: [{ file: rel, startLine, endLine }],
      });
      edges.push(makeEdge(ormSeamId, entityId, 'CONTAINS'));

      i = j;
    }
  }

  return {
    nodes,
    edges,
    diagnostics,
    entitiesByClientKey,
    ormSeamId,
  };
}
