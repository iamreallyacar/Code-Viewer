import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  emptyMetrics,
  emptySideEffects,
  type Diagnostic,
  type GraphEdge,
  type GraphNode,
} from '../ir.js';
import type { PrismaEntityInfo } from './prisma.js';
import type { FrontendHttpCall } from '../stitcher.js';

export interface TypeScriptExtractionResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: Diagnostic[];
  clientContainerId: string | null;
  serverContainerId: string | null;
  httpCalls: FrontendHttpCall[];
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'coverage',
  '.turbo',
  '.vercel',
  'out',
  'public',
  'static',
  'vendor',
  'wwwroot',
]);

const MAX_TS_FILE_BYTES = 512 * 1024;

const HTTP_VERBS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

const PRISMA_READ_OPS = new Set([
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
]);

const PRISMA_WRITE_OPS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
]);

const EXTERNAL_SDKS: Array<{ match: RegExp; id: string; name: string }> = [
  { match: /^stripe(\/|$)/, id: 'l1:external:stripe', name: 'Stripe' },
  { match: /^@aws-sdk\//, id: 'l1:external:aws', name: 'AWS' },
  { match: /^@sentry\//, id: 'l1:external:sentry', name: 'Sentry' },
  { match: /^resend(\/|$)/, id: 'l1:external:resend', name: 'Resend' },
  { match: /^twilio(\/|$)/, id: 'l1:external:twilio', name: 'Twilio' },
  { match: /^openai(\/|$)/, id: 'l1:external:openai', name: 'OpenAI' },
  { match: /^@sendgrid\//, id: 'l1:external:sendgrid', name: 'SendGrid' },
];

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unnamed';
}

function slugifyUnique(value: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hash = (h >>> 0).toString(36).slice(0, 6);
  return `${slugify(value)}-${hash}`;
}

function relPath(repoRoot: string, absPath: string): string {
  return path.relative(repoRoot, absPath).split(path.sep).join('/');
}

function makeEdge(source: string, target: string, kind: GraphEdge['kind'], label?: string): GraphEdge {
  const id = `edge:${source}->${target}:${kind}`;
  return label ? { id, source, target, kind, label } : { id, source, target, kind };
}

function discoverSourceFiles(repoRoot: string): string[] {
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
        const name = entry.name;
        if (
          /\.(ts|tsx|js|jsx|mjs)$/.test(name) &&
          !name.endsWith('.d.ts') &&
          !/\.(test|spec)\.(ts|tsx|js|jsx)$/.test(name) &&
          !/\.config\.(ts|js|mjs|cjs)$/.test(name)
        ) {
          try {
            const st = fs.statSync(fullPath);
            if (st.size <= MAX_TS_FILE_BYTES) {
              results.push(fullPath);
            }
          } catch {
            // ignore unreadable file
          }
        }
      }
    }
  }

  walk(repoRoot);
  return results.sort((a, b) => a.localeCompare(b));
}

function normalizeRouteSegments(segments: string[]): string {
  const filtered = segments.filter((s) => s && !s.startsWith('(') && !s.startsWith('@'));
  return '/' + filtered.join('/');
}

export function normalizeRouteTemplate(rawPath: string): string {
  const clean = rawPath.split('?')[0]?.split('#')[0] ?? rawPath;
  const trimmed = clean.replace(/\/+$/, '') || '/';
  return trimmed
    .split('/')
    .map((seg) => {
      if (!seg) return '';
      if ((seg.startsWith('[') && seg.endsWith(']')) || seg.startsWith(':') || seg === '{param}') {
        return ':param';
      }
      return seg;
    })
    .join('/') || '/';
}

interface FetchCall {
  path: string;
  method: string;
}

interface PrismaTouch {
  entity: PrismaEntityInfo;
  op: 'read' | 'write';
  mutatesEnumFields: string[];
}

interface FileAnalysis {
  absPath: string;
  rel: string;
  lineCount: number;
  directive: 'client' | 'server' | null;
  exportedNames: string[];
  exportedHttpVerbs: string[];
  externalSdks: Array<{ id: string; name: string }>;
  internalImports: string[];
  fetchCalls: FetchCall[];
  prismaTouches: PrismaTouch[];
  envVars: string[];
}

function extractFetchUrl(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    let url = node.head.text;
    for (const span of node.templateSpans) {
      url += ':param' + span.literal.text;
    }
    return url;
  }
  return null;
}

function extractFetchMethod(arg: ts.Expression | undefined): string {
  if (!arg || !ts.isObjectLiteralExpression(arg)) return 'GET';
  for (const prop of arg.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === 'method' &&
      ts.isStringLiteral(prop.initializer)
    ) {
      return prop.initializer.text.toUpperCase();
    }
  }
  return 'GET';
}

function hasObjectProperty(expr: ts.Expression, propNames: Set<string>): string[] {
  const found: string[] = [];
  function visit(n: ts.Node): void {
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && propNames.has(n.name.text)) {
      found.push(n.name.text);
    } else if (ts.isShorthandPropertyAssignment(n) && propNames.has(n.name.text)) {
      found.push(n.name.text);
    }
    ts.forEachChild(n, visit);
  }
  visit(expr);
  return found;
}

function analyzeFile(
  repoRoot: string,
  absPath: string,
  entitiesByClientKey: Map<string, PrismaEntityInfo>,
): FileAnalysis {
  const raw = fs.readFileSync(absPath, 'utf8');
  const rel = relPath(repoRoot, absPath);
  const lineCount = raw.split('\n').length;
  const scriptKind = absPath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : absPath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : absPath.endsWith('.js') || absPath.endsWith('.mjs')
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;

  const sf = ts.createSourceFile(absPath, raw, ts.ScriptTarget.Latest, true, scriptKind);

  let directive: 'client' | 'server' | null = null;
  const firstStmt = sf.statements[0];
  if (firstStmt && ts.isExpressionStatement(firstStmt) && ts.isStringLiteral(firstStmt.expression)) {
    if (firstStmt.expression.text === 'use client') directive = 'client';
    if (firstStmt.expression.text === 'use server') directive = 'server';
  }

  const exportedNames: string[] = [];
  const exportedHttpVerbs: string[] = [];
  const externalSdks = new Map<string, { id: string; name: string }>();
  const internalImports: string[] = [];
  const fetchCalls: FetchCall[] = [];
  const prismaTouches: PrismaTouch[] = [];
  const envVars = new Set<string>();

  const hasExportModifier = (node: ts.Node): boolean => {
    if (!ts.canHaveModifiers(node)) return false;
    const mods = ts.getModifiers(node);
    return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  };

  function visit(node: ts.Node): void {
    // Imports
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      let matchedExternal = false;
      for (const sdk of EXTERNAL_SDKS) {
        if (sdk.match.test(spec)) {
          externalSdks.set(sdk.id, { id: sdk.id, name: sdk.name });
          matchedExternal = true;
          break;
        }
      }
      if (!matchedExternal && (spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('~/'))) {
        internalImports.push(spec);
      }
    }

    // Exported functions
    if (ts.isFunctionDeclaration(node) && node.name && hasExportModifier(node)) {
      const name = node.name.text;
      exportedNames.push(name);
      if (HTTP_VERBS.has(name)) {
        exportedHttpVerbs.push(name);
      }
      // Check inline 'use server' directive inside function body
      const bodyFirst = node.body?.statements[0];
      if (
        bodyFirst &&
        ts.isExpressionStatement(bodyFirst) &&
        ts.isStringLiteral(bodyFirst.expression) &&
        bodyFirst.expression.text === 'use server'
      ) {
        directive = 'server';
      }
    }

    // Exported variable declarations (e.g. export const POST = ..., export const validateOrder = ...)
    if (ts.isVariableStatement(node) && hasExportModifier(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const name = decl.name.text;
          exportedNames.push(name);
          if (HTTP_VERBS.has(name)) {
            exportedHttpVerbs.push(name);
          }
        }
      }
    }

    // process.env.KEY
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'process' &&
      node.expression.name.text === 'env'
    ) {
      envVars.add(node.name.text);
    }

    // Call expressions: fetch(...) and prisma.<model>.<op>(...)
    if (ts.isCallExpression(node)) {
      // fetch('/api/...')
      if (ts.isIdentifier(node.expression) && node.expression.text === 'fetch') {
        const firstArg = node.arguments[0];
        if (firstArg) {
          const url = extractFetchUrl(firstArg);
          if (url && (url.startsWith('/') || url.includes('/api/'))) {
            const method = extractFetchMethod(node.arguments[1]);
            fetchCalls.push({ path: url, method });
          }
        }
      }

      // Typed OpenAPI / wrapper client calls: requestApi<T>('PUT', { url: '/api/v1/...' })
      if (node.arguments.length >= 2) {
        const arg0 = node.arguments[0]!;
        const arg1 = node.arguments[1]!;
        if (ts.isStringLiteral(arg0) && HTTP_VERBS.has(arg0.text.toUpperCase()) && ts.isObjectLiteralExpression(arg1)) {
          for (const prop of arg1.properties) {
            if (
              ts.isPropertyAssignment(prop) &&
              ts.isIdentifier(prop.name) &&
              prop.name.text === 'url'
            ) {
              const url = extractFetchUrl(prop.initializer);
              if (url && (url.startsWith('/') || url.includes('/api/'))) {
                fetchCalls.push({ path: url, method: arg0.text.toUpperCase() });
              }
            }
          }
        }
      }

      // axios.<verb>(url, ...) or apiClient.<verb>(url, ...)
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.arguments.length >= 1
      ) {
        const methodName = node.expression.name.text.toUpperCase();
        if (HTTP_VERBS.has(methodName)) {
          const url = extractFetchUrl(node.arguments[0]!);
          if (url && (url.startsWith('/') || url.includes('/api/'))) {
            fetchCalls.push({ path: url, method: methodName });
          }
        }
      }

      // <client>.<model>.<op>(...)
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isPropertyAccessExpression(node.expression.expression)
      ) {
        const opName = node.expression.name.text;
        const modelKey = node.expression.expression.name.text;
        const entity = entitiesByClientKey.get(modelKey);
        if (entity) {
          if (PRISMA_READ_OPS.has(opName)) {
            prismaTouches.push({ entity, op: 'read', mutatesEnumFields: [] });
          } else if (PRISMA_WRITE_OPS.has(opName)) {
            let mutatesEnumFields: string[] = [];
            if (
              (opName === 'update' || opName === 'updateMany' || opName === 'upsert') &&
              entity.enumFields.length > 0 &&
              node.arguments[0]
            ) {
              mutatesEnumFields = hasObjectProperty(node.arguments[0], new Set(entity.enumFields));
            }
            prismaTouches.push({ entity, op: 'write', mutatesEnumFields });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  return {
    absPath,
    rel,
    lineCount,
    directive,
    exportedNames,
    exportedHttpVerbs,
    externalSdks: Array.from(externalSdks.values()),
    internalImports,
    fetchCalls,
    prismaTouches,
    envVars: Array.from(envVars),
  };
}

function resolveImportPath(repoRoot: string, fromAbs: string, spec: string, knownRelFiles: Set<string>): string | null {
  let candidateBase: string;
  if (spec.startsWith('@/') || spec.startsWith('~/')) {
    const stripped = spec.slice(2);
    const srcCandidate = path.join(repoRoot, 'src', stripped);
    const rootCandidate = path.join(repoRoot, stripped);
    candidateBase = fs.existsSync(srcCandidate) || knownRelFiles.has(relPath(repoRoot, `${srcCandidate}.ts`))
      ? srcCandidate
      : rootCandidate;
  } else {
    candidateBase = path.resolve(path.dirname(fromAbs), spec);
  }

  const candidates = [
    candidateBase,
    `${candidateBase}.ts`,
    `${candidateBase}.tsx`,
    `${candidateBase}.js`,
    `${candidateBase}.jsx`,
    path.join(candidateBase, 'index.ts'),
    path.join(candidateBase, 'index.tsx'),
    path.join(candidateBase, 'index.js'),
  ];

  for (const c of candidates) {
    const r = relPath(repoRoot, c);
    if (knownRelFiles.has(r)) return r;
  }
  return null;
}

function classifyNextRoute(rel: string):
  | { type: 'app_page'; routePath: string }
  | { type: 'app_api'; routePath: string }
  | { type: 'pages_page'; routePath: string }
  | { type: 'pages_api'; routePath: string }
  | null {
  // App Router: (src/)?app/.../page.(tsx|ts|jsx|js) or route.(ts|tsx|js|mjs)
  const appMatch = /^(?:.*\/)?app\/(.*)\/(page|route)\.(tsx|ts|jsx|js|mjs)$/.exec(rel);
  if (appMatch) {
    const segments = (appMatch[1] ?? '').split('/').filter(Boolean);
    const routePath = normalizeRouteSegments(segments);
    return appMatch[2] === 'page' ? { type: 'app_page', routePath } : { type: 'app_api', routePath };
  }
  const rootAppMatch = /^(?:.*\/)?app\/(page|route)\.(tsx|ts|jsx|js|mjs)$/.exec(rel);
  if (rootAppMatch) {
    return rootAppMatch[1] === 'page' ? { type: 'app_page', routePath: '/' } : { type: 'app_api', routePath: '/' };
  }

  // Pages Router API: (src/)?pages/api/...
  const pagesApiMatch = /^(?:.*\/)?pages\/api\/(.+)\.(ts|tsx|js|jsx|mjs)$/.exec(rel);
  if (pagesApiMatch?.[1]) {
    const cleaned = pagesApiMatch[1].replace(/\/index$/, '');
    return { type: 'pages_api', routePath: `/api/${cleaned}` };
  }

  // Pages Router page: (src/)?pages/...
  const pagesMatch = /^(?:.*\/)?pages\/(.+)\.(tsx|jsx)$/.exec(rel);
  if (pagesMatch?.[1]) {
    const base = path.basename(pagesMatch[1]);
    if (!base.startsWith('_')) {
      const cleaned = pagesMatch[1].replace(/\/index$/, '').replace(/^index$/, '');
      return { type: 'pages_page', routePath: cleaned ? `/${cleaned}` : '/' };
    }
  }

  return null;
}

export function extractTypeScript(
  repoRoot: string,
  systemId: string,
  entitiesByClientKey: Map<string, PrismaEntityInfo>,
): TypeScriptExtractionResult {
  const files = discoverSourceFiles(repoRoot);
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const diagnostics: Diagnostic[] = [];

  if (files.length === 0) {
    return { nodes: [], edges: [], diagnostics, clientContainerId: null, serverContainerId: null, httpCalls: [] };
  }

  const addNode = (node: GraphNode) => {
    if (!nodes.has(node.id)) {
      nodes.set(node.id, node);
    }
  };
  const addEdge = (edge: GraphEdge) => {
    edges.set(edge.id, edge);
  };

  const analyses = files.map((f) => analyzeFile(repoRoot, f, entitiesByClientKey));
  const knownRelFiles = new Set(analyses.map((a) => a.rel));

  const clientContainerId = 'l2:container:client-ui';
  const serverContainerId = 'l2:container:server-api';

  let hasClientNodes = false;
  let hasServerNodes = false;
  let hasStripeWebhook = false;

  const fileToNodeIds = new Map<string, string[]>();
  const apiEndpointsByNormalizedRoute = new Map<string, Array<{ id: string; method: string; path: string }>>();

  for (const analysis of analyses) {
    const routeInfo = classifyNextRoute(analysis.rel);
    const createdNodeIds: string[] = [];

    const buildSideEffects = () => {
      const se = emptySideEffects();
      for (const sdk of analysis.externalSdks) se.callsExternal.push(sdk.name);
      for (const env of analysis.envVars) se.readsEnv.push(env);
      for (const touch of analysis.prismaTouches) {
        if (touch.op === 'read') se.readsDb.push(touch.entity.name);
        else se.writesDb.push(touch.entity.name);
        for (const f of touch.mutatesEnumFields) {
          se.mutatesState.push(`${touch.entity.name}.${f}`);
        }
      }
      return se;
    };

    const attachCommonEdges = (nodeId: string) => {
      for (const sdk of analysis.externalSdks) {
        addNode({
          id: sdk.id,
          name: sdk.name,
          abstractionLevel: 'L1',
          kind: 'external_service',
          parentId: null,
          contract: { summary: `External SDK (${sdk.name})` },
          sideEffects: emptySideEffects(),
          metrics: emptyMetrics(),
          sourceRefs: [{ file: analysis.rel, startLine: 1, endLine: analysis.lineCount }],
        });
        addEdge(makeEdge(nodeId, sdk.id, 'CALLS_EXTERNAL', sdk.name));
      }
      for (const touch of analysis.prismaTouches) {
        if (touch.op === 'read') {
          addEdge(makeEdge(nodeId, touch.entity.id, 'READS_ENTITY', touch.entity.name));
        } else {
          addEdge(makeEdge(nodeId, touch.entity.id, 'WRITES_ENTITY', touch.entity.name));
        }
        if (touch.mutatesEnumFields.length > 0) {
          addEdge(
            makeEdge(
              nodeId,
              touch.entity.id,
              'MUTATES_STATE',
              `${touch.entity.name}.${touch.mutatesEnumFields.join(',')}`,
            ),
          );
        }
      }
    };

    if (routeInfo?.type === 'app_page' || routeInfo?.type === 'pages_page') {
      hasClientNodes = true;
      const nodeId = `l4:ui:${slugify(routeInfo.routePath === '/' ? 'home' : routeInfo.routePath)}`;
      addNode({
        id: nodeId,
        name: `Page ${routeInfo.routePath}`,
        abstractionLevel: 'L4',
        kind: 'ui_route',
        parentId: clientContainerId,
        contract: {
          summary: `Next.js UI route (${analysis.directive === 'client' ? 'client' : 'server'} component)`,
          path: routeInfo.routePath,
          exports: analysis.exportedNames,
        },
        sideEffects: buildSideEffects(),
        metrics: emptyMetrics(),
        sourceRefs: [{ file: analysis.rel, startLine: 1, endLine: analysis.lineCount }],
      });
      attachCommonEdges(nodeId);
      createdNodeIds.push(nodeId);
    } else if (routeInfo?.type === 'app_api' || routeInfo?.type === 'pages_api') {
      hasServerNodes = true;
      const verbs = analysis.exportedHttpVerbs.length > 0 ? analysis.exportedHttpVerbs : ['HANDLER'];
      const normRoute = normalizeRouteTemplate(routeInfo.routePath);
      const isStripeWebhook =
        routeInfo.routePath.toLowerCase().includes('webhook') &&
        (routeInfo.routePath.toLowerCase().includes('stripe') ||
          analysis.externalSdks.some((s) => s.id === 'l1:external:stripe'));

      if (isStripeWebhook) {
        hasStripeWebhook = true;
      }

      for (const verb of verbs) {
        const nodeId = `l4:api:${verb.toLowerCase()}-${slugify(routeInfo.routePath)}`;
        addNode({
          id: nodeId,
          name: `${verb} ${routeInfo.routePath}`,
          abstractionLevel: 'L4',
          kind: 'api_endpoint',
          parentId: isStripeWebhook ? 'l2:seam:stripe-webhook' : serverContainerId,
          contract: {
            summary: `Next.js API route handler`,
            method: verb,
            path: routeInfo.routePath,
            exports: analysis.exportedNames,
          },
          sideEffects: buildSideEffects(),
          metrics: emptyMetrics(),
          sourceRefs: [{ file: analysis.rel, startLine: 1, endLine: analysis.lineCount }],
        });
        attachCommonEdges(nodeId);
        createdNodeIds.push(nodeId);

        const list = apiEndpointsByNormalizedRoute.get(normRoute) ?? [];
        list.push({ id: nodeId, method: verb, path: routeInfo.routePath });
        apiEndpointsByNormalizedRoute.set(normRoute, list);
      }
    } else {
      // Non-route module: include if it's a server action, validator, or has meaningful architectural signals
      const isInteresting =
        analysis.directive === 'server' ||
        analysis.prismaTouches.length > 0 ||
        analysis.externalSdks.length > 0 ||
        analysis.fetchCalls.length > 0 ||
        (analysis.exportedNames.length > 0 &&
          /(actions|services|lib|server|validators|rules|domain|components|api)\//.test(analysis.rel));

      if (isInteresting) {
        const isValidator = /(validator|validate|rules|policy|guard)/i.test(analysis.rel);
        const baseName = path.basename(analysis.rel, path.extname(analysis.rel));
        const isClientSide =
          analysis.directive === 'client' ||
          analysis.rel.includes('components/') ||
          analysis.rel.includes('frontend/');
        if (isClientSide) hasClientNodes = true;
        else hasServerNodes = true;

        const nodeId = `l4:${isValidator ? 'validator' : 'service'}:${slugifyUnique(analysis.rel.replace(/\.[^.]+$/, ''))}`;
        addNode({
          id: nodeId,
          name: baseName,
          abstractionLevel: 'L4',
          kind: isValidator ? 'rule_validator' : 'service',
          parentId: isClientSide ? clientContainerId : serverContainerId,
          contract: {
            summary:
              analysis.directive === 'server'
                ? `Next.js Server Actions (${analysis.rel})`
                : isValidator
                  ? `Domain validator (${analysis.rel})`
                  : `Module (${analysis.rel})`,
            exports: analysis.exportedNames,
          },
          sideEffects: buildSideEffects(),
          metrics: emptyMetrics(),
          sourceRefs: [{ file: analysis.rel, startLine: 1, endLine: analysis.lineCount }],
        });
        attachCommonEdges(nodeId);
        createdNodeIds.push(nodeId);
      }
    }

    if (createdNodeIds.length > 0) {
      fileToNodeIds.set(analysis.rel, createdNodeIds);
    }
  }

  // Second pass: resolve fetch() calls -> CALLS_HTTP and internal imports -> CALLS_INTERNAL
  const httpCalls: FrontendHttpCall[] = [];
  for (const analysis of analyses) {
    const sourceNodeIds = fileToNodeIds.get(analysis.rel);
    if (!sourceNodeIds || sourceNodeIds.length === 0) continue;

    for (const srcId of sourceNodeIds) {
      // Fetch / HTTP client calls
      for (const call of analysis.fetchCalls) {
        httpCalls.push({
          sourceNodeId: srcId,
          method: call.method,
          path: call.path,
          sourceRef: { file: analysis.rel, startLine: 1, endLine: analysis.lineCount },
        });
        const normTarget = normalizeRouteTemplate(call.path);
        const candidates = apiEndpointsByNormalizedRoute.get(normTarget);
        if (candidates && candidates.length > 0) {
          const exact = candidates.find((c) => c.method === call.method);
          if (exact) {
            addEdge(makeEdge(srcId, exact.id, 'CALLS_HTTP', `${call.method} ${call.path}`));
          }
        }
      }

      // Internal imports
      for (const spec of analysis.internalImports) {
        const targetRel = resolveImportPath(repoRoot, analysis.absPath, spec, knownRelFiles);
        if (!targetRel || targetRel === analysis.rel) continue;
        const targetIds = fileToNodeIds.get(targetRel);
        if (!targetIds) continue;
        for (const tgtId of targetIds) {
          if (tgtId !== srcId) {
            addEdge(makeEdge(srcId, tgtId, 'CALLS_INTERNAL'));
          }
        }
      }
    }
  }

  // Emit L2 containers & seams
  if (hasClientNodes) {
    addNode({
      id: clientContainerId,
      name: 'Client UI',
      abstractionLevel: 'L2',
      kind: 'container',
      parentId: systemId,
      contract: { summary: 'React / Next.js client pages and UI components' },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: [],
    });
    addEdge(makeEdge(systemId, clientContainerId, 'CONTAINS'));
  }

  if (hasServerNodes) {
    let isNextJs = false;
    try {
      const pkgPath = path.join(repoRoot, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
        isNextJs = /"next"\s*:/.test(pkgRaw);
      }
    } catch {
      // ignore
    }
    addNode({
      id: serverContainerId,
      name: isNextJs ? 'Next.js Server / API' : 'Server / API',
      abstractionLevel: 'L2',
      kind: 'container',
      parentId: systemId,
      contract: {
        summary: isNextJs
          ? 'Next.js API route handlers, server actions, and backend services'
          : 'API route handlers, server actions, and backend services',
      },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: [],
    });
    addEdge(makeEdge(systemId, serverContainerId, 'CONTAINS'));
  }

  if (hasStripeWebhook) {
    const webhookSeamId = 'l2:seam:stripe-webhook';
    addNode({
      id: webhookSeamId,
      name: 'Stripe Webhook Seam',
      abstractionLevel: 'L2',
      kind: 'seam',
      parentId: systemId,
      contract: { summary: 'Inbound Stripe webhook boundary' },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: [],
    });
    addEdge(makeEdge(systemId, webhookSeamId, 'CONTAINS'));
    if (nodes.has('l1:external:stripe')) {
      addEdge(makeEdge('l1:external:stripe', webhookSeamId, 'CALLS_HTTP', 'Webhook'));
    }
  }

  // Add CONTAINS edges for all L4 nodes to their current L2 parent (grouping.ts will re-parent L4 -> L3 -> L2)
  for (const node of nodes.values()) {
    if (node.abstractionLevel === 'L4' && node.parentId) {
      addEdge(makeEdge(node.parentId, node.id, 'CONTAINS'));
    }
  }

  return {
    nodes: Array.from(nodes.values()),
    edges: Array.from(edges.values()),
    diagnostics,
    clientContainerId: hasClientNodes ? clientContainerId : null,
    serverContainerId: hasServerNodes ? serverContainerId : null,
    httpCalls,
  };
}
