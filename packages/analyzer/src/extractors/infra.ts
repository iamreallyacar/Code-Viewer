import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  emptyMetrics,
  emptySideEffects,
  type Diagnostic,
  type GraphEdge,
  type GraphNode,
} from '../ir.js';

export interface InfraExtractionResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: Diagnostic[];
}

const DATASTORE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /postgres|postgresql|postgis/i, label: 'PostgreSQL' },
  { pattern: /mysql|mariadb/i, label: 'MySQL' },
  { pattern: /mongo/i, label: 'MongoDB' },
  { pattern: /redis|valkey/i, label: 'Redis' },
  { pattern: /sqlite/i, label: 'SQLite' },
  { pattern: /elasticsearch|opensearch/i, label: 'Elasticsearch' },
  { pattern: /rabbitmq|kafka|nats/i, label: 'Message Broker' },
];

const EXTERNAL_ENV_PREFIXES: Array<{ prefix: string; id: string; name: string }> = [
  { prefix: 'STRIPE_', id: 'l1:external:stripe', name: 'Stripe' },
  { prefix: 'SENDGRID_', id: 'l1:external:sendgrid', name: 'SendGrid' },
  { prefix: 'TWILIO_', id: 'l1:external:twilio', name: 'Twilio' },
  { prefix: 'AWS_', id: 'l1:external:aws', name: 'AWS' },
  { prefix: 'SENTRY_', id: 'l1:external:sentry', name: 'Sentry' },
  { prefix: 'OPENAI_', id: 'l1:external:openai', name: 'OpenAI' },
  { prefix: 'RESEND_', id: 'l1:external:resend', name: 'Resend' },
  { prefix: 'CLERK_', id: 'l1:external:clerk', name: 'Clerk' },
  { prefix: 'AUTH0_', id: 'l1:external:auth0', name: 'Auth0' },
];

const EXTERNAL_SDK_PACKAGES: Array<{ match: RegExp; id: string; name: string }> = [
  { match: /^stripe$/, id: 'l1:external:stripe', name: 'Stripe' },
  { match: /^@aws-sdk\//, id: 'l1:external:aws', name: 'AWS' },
  { match: /^@sentry\//, id: 'l1:external:sentry', name: 'Sentry' },
  { match: /^resend$/, id: 'l1:external:resend', name: 'Resend' },
  { match: /^twilio$/, id: 'l1:external:twilio', name: 'Twilio' },
  { match: /^openai$/, id: 'l1:external:openai', name: 'OpenAI' },
  { match: /^@sendgrid\//, id: 'l1:external:sendgrid', name: 'SendGrid' },
];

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

function classifyDatastore(imageOrName: string): string | null {
  for (const entry of DATASTORE_PATTERNS) {
    if (entry.pattern.test(imageOrName)) {
      return entry.label;
    }
  }
  return null;
}

function discoverPackageJsonFiles(repoRoot: string): string[] {
  const results: string[] = [];
  const rootPkg = path.join(repoRoot, 'package.json');
  if (fs.existsSync(rootPkg)) {
    results.push(rootPkg);
  }

  const candidateDirs = ['packages', 'apps', 'services', 'web', 'frontend', 'client', 'backend', 'server', 'api'];
  for (const dirName of candidateDirs) {
    const dirPath = path.join(repoRoot, dirName);
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) continue;

    const directPkg = path.join(dirPath, 'package.json');
    if (fs.existsSync(directPkg)) {
      results.push(directPkg);
    }

    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const nestedPkg = path.join(dirPath, entry.name, 'package.json');
      if (fs.existsSync(nestedPkg)) {
        results.push(nestedPkg);
      }
    }
  }

  return Array.from(new Set(results)).sort((a, b) => a.localeCompare(b));
}

export function extractInfra(repoRoot: string, repoName: string, systemId: string): InfraExtractionResult {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const diagnostics: Diagnostic[] = [];

  const addNode = (node: GraphNode) => {
    const existing = nodes.get(node.id);
    if (!existing) {
      nodes.set(node.id, node);
      return;
    }
    existing.sourceRefs.push(...node.sourceRefs);
    if (node.contract.envVars) {
      existing.contract.envVars = [...(existing.contract.envVars ?? []), ...node.contract.envVars];
    }
    if (node.contract.dependencies) {
      existing.contract.dependencies = [...(existing.contract.dependencies ?? []), ...node.contract.dependencies];
    }
    existing.sideEffects.readsEnv.push(...node.sideEffects.readsEnv);
    existing.sideEffects.callsExternal.push(...node.sideEffects.callsExternal);
    existing.sideEffects.readsDb.push(...node.sideEffects.readsDb);
  };

  const addEdge = (edge: GraphEdge) => {
    edges.set(edge.id, edge);
  };

  // Root L1 System node
  addNode({
    id: systemId,
    name: repoName,
    abstractionLevel: 'L1',
    kind: 'system',
    parentId: null,
    contract: { summary: `System root for ${repoName}` },
    sideEffects: emptySideEffects(),
    metrics: emptyMetrics(),
    sourceRefs: [],
  });

  // 1. Parse docker-compose.yml / compose.yml
  const composeCandidates = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
  for (const filename of composeCandidates) {
    const composePath = path.join(repoRoot, filename);
    if (!fs.existsSync(composePath)) continue;

    try {
      const raw = fs.readFileSync(composePath, 'utf8');
      const parsed = YAML.parse(raw) as { services?: Record<string, Record<string, unknown>> } | null;
      const services = parsed?.services;
      if (!services || typeof services !== 'object') continue;

      const lineCount = raw.split('\n').length;
      const fileRef = { file: relPath(repoRoot, composePath), startLine: 1, endLine: lineCount };

      const serviceNames = Object.keys(services).sort((a, b) => a.localeCompare(b));
      for (const svcName of serviceNames) {
        const svc = services[svcName] ?? {};
        const image = typeof svc.image === 'string' ? svc.image : '';
        const datastoreLabel = classifyDatastore(`${svcName} ${image}`);
        const envVars: string[] = [];

        if (Array.isArray(svc.environment)) {
          for (const item of svc.environment) {
            if (typeof item === 'string') {
              const key = item.split('=')[0]?.trim();
              if (key) envVars.push(key);
            }
          }
        } else if (svc.environment && typeof svc.environment === 'object') {
          envVars.push(...Object.keys(svc.environment as Record<string, unknown>));
        }

        if (datastoreLabel) {
          const dsId = `l1:datastore:${slugify(svcName)}`;
          addNode({
            id: dsId,
            name: `${datastoreLabel} (${svcName})`,
            abstractionLevel: 'L1',
            kind: 'datastore',
            parentId: null,
            contract: {
              summary: image ? `Docker image: ${image}` : `Datastore service ${svcName}`,
              protocol: datastoreLabel,
            },
            sideEffects: emptySideEffects(),
            metrics: emptyMetrics(),
            sourceRefs: [fileRef],
          });
          addEdge(makeEdge(systemId, dsId, 'READS_ENTITY', datastoreLabel));
        } else {
          const containerId = `l2:container:docker-${slugify(svcName)}`;
          const sideEffects = emptySideEffects();
          sideEffects.readsEnv.push(...envVars);
          addNode({
            id: containerId,
            name: svcName,
            abstractionLevel: 'L2',
            kind: 'container',
            parentId: systemId,
            contract: {
              summary: image ? `Docker service (${image})` : `Docker service (${svcName})`,
              envVars,
            },
            sideEffects,
            metrics: emptyMetrics(),
            sourceRefs: [fileRef],
          });
          addEdge(makeEdge(systemId, containerId, 'CONTAINS'));
        }
      }
    } catch (err) {
      diagnostics.push({
        severity: 'warning',
        code: 'INFRA_COMPOSE_PARSE_ERROR',
        message: `Failed to parse ${filename}: ${err instanceof Error ? err.message : String(err)}`,
        sourceRef: { file: filename, startLine: 1, endLine: 1 },
      });
    }
  }

  // 2. Parse .env.example / .env.sample / .env.template
  const envCandidates = ['.env.example', '.env.sample', '.env.template'];
  for (const filename of envCandidates) {
    const envPath = path.join(repoRoot, filename);
    if (!fs.existsSync(envPath)) continue;

    const raw = fs.readFileSync(envPath, 'utf8');
    const lines = raw.split('\n');
    const envKeys: string[] = [];
    const envValues = new Map<string, string>();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const match = /^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
      if (match?.[1]) {
        envKeys.push(match[1]);
        envValues.set(match[1], (match[2] ?? '').trim());
      }
    }

    if (envKeys.length > 0) {
      const envSeamId = 'l2:seam:env-config';
      addNode({
        id: envSeamId,
        name: 'Environment Config',
        abstractionLevel: 'L2',
        kind: 'seam',
        parentId: systemId,
        contract: {
          summary: `${envKeys.length} environment variables declared in ${filename}`,
          envVars: envKeys,
        },
        sideEffects: emptySideEffects(),
        metrics: emptyMetrics(),
        sourceRefs: [{ file: filename, startLine: 1, endLine: lines.length }],
      });
      addEdge(makeEdge(systemId, envSeamId, 'CONTAINS'));

      for (const key of envKeys) {
        for (const ext of EXTERNAL_ENV_PREFIXES) {
          if (key.startsWith(ext.prefix)) {
            addNode({
              id: ext.id,
              name: ext.name,
              abstractionLevel: 'L1',
              kind: 'external_service',
              parentId: null,
              contract: {
                summary: `External service inferred from ${filename} (${key})`,
                envVars: [key],
              },
              sideEffects: emptySideEffects(),
              metrics: emptyMetrics(),
              sourceRefs: [{ file: filename, startLine: 1, endLine: lines.length }],
            });
            addEdge(makeEdge(systemId, ext.id, 'CALLS_EXTERNAL', ext.name));
          }
        }

        if (/^(DATABASE_URL|POSTGRES_|REDIS_URL|MONGO_URI)/.test(key)) {
          const val = envValues.get(key) ?? '';
          const dsLabel = classifyDatastore(`${key} ${val}`) ?? 'Database';
          const dsId = `l1:datastore:${slugify(dsLabel)}`;
          const alreadyHasDatastore = Array.from(nodes.values()).some(
            (n) => n.kind === 'datastore' && n.contract.protocol === dsLabel,
          );
          if (!alreadyHasDatastore) {
            addNode({
              id: dsId,
              name: dsLabel,
              abstractionLevel: 'L1',
              kind: 'datastore',
              parentId: null,
              contract: {
                summary: `Datastore inferred from ${filename} (${key})`,
                protocol: dsLabel,
                envVars: [key],
              },
              sideEffects: emptySideEffects(),
              metrics: emptyMetrics(),
              sourceRefs: [{ file: filename, startLine: 1, endLine: lines.length }],
            });
            addEdge(makeEdge(systemId, dsId, 'READS_ENTITY', dsLabel));
          }
        }
      }
    }
  }

  // 3. Parse package.json files (root + workspace/sub-packages)
  const pkgFiles = discoverPackageJsonFiles(repoRoot);
  let hasWebFrontend = false;

  for (const pkgPath of pkgFiles) {
    try {
      const raw = fs.readFileSync(pkgPath, 'utf8');
      const pkg = JSON.parse(raw) as {
        name?: string;
        workspaces?: string[];
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        bin?: unknown;
      };
      const relativePkg = relPath(repoRoot, pkgPath);
      const lineCount = raw.split('\n').length;
      const isRootMonorepo = relativePkg === 'package.json' && Array.isArray(pkg.workspaces) && pkg.workspaces.length > 0;

      const deps = Object.keys(pkg.dependencies ?? {});
      const allDeps = Array.from(new Set([...deps, ...Object.keys(pkg.devDependencies ?? {})]));

      if (!isRootMonorepo) {
        const pkgName = pkg.name ?? path.basename(path.dirname(pkgPath));
        const isFrontend = allDeps.some((d) => ['react', 'next', 'vue', 'svelte', 'vite'].includes(d));
        const isBackend = allDeps.some((d) => ['express', 'fastify', 'koa', 'hono', 'next', '@nestjs/core'].includes(d));
        if (isFrontend) hasWebFrontend = true;

        const role =
          isFrontend && isBackend
            ? 'Full-Stack Web App'
            : isFrontend
              ? 'Web Frontend'
              : isBackend
                ? 'Backend Service'
                : pkg.bin
                  ? 'CLI Package'
                  : 'Node Package';

        const containerId = `l2:container:pkg-${slugify(pkgName)}`;
        const sideEffects = emptySideEffects();

        for (const dep of deps) {
          for (const ext of EXTERNAL_SDK_PACKAGES) {
            if (ext.match.test(dep)) {
              sideEffects.callsExternal.push(ext.name);
              addNode({
                id: ext.id,
                name: ext.name,
                abstractionLevel: 'L1',
                kind: 'external_service',
                parentId: null,
                contract: {
                  summary: `External SDK dependency (${dep})`,
                },
                sideEffects: emptySideEffects(),
                metrics: emptyMetrics(),
                sourceRefs: [{ file: relativePkg, startLine: 1, endLine: lineCount }],
              });
              addEdge(makeEdge(systemId, ext.id, 'CALLS_EXTERNAL', ext.name));
              addEdge(makeEdge(containerId, ext.id, 'CALLS_EXTERNAL', ext.name));
            }
          }
        }

        addNode({
          id: containerId,
          name: pkgName,
          abstractionLevel: 'L2',
          kind: 'container',
          parentId: systemId,
          contract: {
            summary: `${role} (${relativePkg})`,
            dependencies: deps.slice(0, 20),
          },
          sideEffects,
          metrics: emptyMetrics(),
          sourceRefs: [{ file: relativePkg, startLine: 1, endLine: lineCount }],
        });
        addEdge(makeEdge(systemId, containerId, 'CONTAINS'));
      }
    } catch (err) {
      diagnostics.push({
        severity: 'warning',
        code: 'INFRA_PACKAGE_JSON_PARSE_ERROR',
        message: `Failed to parse ${relPath(repoRoot, pkgPath)}: ${err instanceof Error ? err.message : String(err)}`,
        sourceRef: { file: relPath(repoRoot, pkgPath), startLine: 1, endLine: 1 },
      });
    }
  }

  if (hasWebFrontend) {
    const actorId = 'l1:actor:browser';
    addNode({
      id: actorId,
      name: 'Browser / Client',
      abstractionLevel: 'L1',
      kind: 'actor',
      parentId: null,
      contract: { summary: 'End-user browser interacting with the web application' },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: [],
    });
    addEdge(makeEdge(actorId, systemId, 'CALLS_HTTP', 'HTTPS'));
  }

  return {
    nodes: Array.from(nodes.values()),
    edges: Array.from(edges.values()),
    diagnostics,
  };
}
