import fs from 'node:fs';
import path from 'node:path';
import {
  emptyMetrics,
  emptySideEffects,
  type Diagnostic,
  type GraphEdge,
  type GraphNode,
} from '../ir.js';

export interface DotNetExtractionResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: Diagnostic[];
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'bin',
  'obj',
  'dist',
  'build',
  'coverage',
  '.vs',
  '.idea',
]);

const EF_READ_OPS = new Set([
  'Find',
  'FindAsync',
  'First',
  'FirstAsync',
  'FirstOrDefault',
  'FirstOrDefaultAsync',
  'Single',
  'SingleAsync',
  'SingleOrDefault',
  'SingleOrDefaultAsync',
  'Where',
  'ToList',
  'ToListAsync',
  'ToArray',
  'ToArrayAsync',
  'Any',
  'AnyAsync',
  'All',
  'AllAsync',
  'Count',
  'CountAsync',
  'LongCountAsync',
  'AsNoTracking',
  'Include',
  'ThenInclude',
  'OrderBy',
  'OrderByDescending',
  'Select',
]);

const EF_WRITE_OPS = new Set([
  'Add',
  'AddAsync',
  'AddRange',
  'AddRangeAsync',
  'Update',
  'UpdateRange',
  'Remove',
  'RemoveRange',
  'ExecuteUpdate',
  'ExecuteUpdateAsync',
  'ExecuteDelete',
  'ExecuteDeleteAsync',
]);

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

function stripComments(source: string): string {
  // Preserve line numbers without creating massive space runs that cause regex backtracking
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => {
      const newlines = m.match(/\n/g);
      return newlines ? newlines.join('') : ' ';
    })
    .replace(/\/\/[^\n]*/g, '');
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function extractBraceBlock(text: string, openBraceIndex: number): { body: string; endIndex: number } {
  let depth = 0;
  let inString: '"' | "'" | null = null;
  let escaped = false;

  for (let i = openBraceIndex; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { body: text.slice(openBraceIndex + 1, i), endIndex: i };
      }
    }
  }
  return { body: text.slice(openBraceIndex + 1), endIndex: text.length - 1 };
}

interface DiscoveredDotNetFiles {
  csprojFiles: string[];
  slnFiles: string[];
  csFiles: string[];
}

function discoverDotNetFiles(repoRoot: string): DiscoveredDotNetFiles {
  const csprojFiles: string[] = [];
  const slnFiles: string[] = [];
  const csFiles: string[] = [];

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
        if (name.endsWith('.csproj')) {
          csprojFiles.push(fullPath);
        } else if (name.endsWith('.sln') || name.endsWith('.slnx')) {
          slnFiles.push(fullPath);
        } else if (
          name.endsWith('.cs') &&
          !name.endsWith('Tests.cs') &&
          !name.endsWith('Test.cs') &&
          !name.endsWith('.Designer.cs') &&
          !name.includes('Migrations')
        ) {
          const normalized = fullPath.split(path.sep).join('/');
          if (!/\/(Migrations|Tests?)\//i.test(normalized)) {
            csFiles.push(fullPath);
          }
        }
      }
    }
  }

  walk(repoRoot);
  return {
    csprojFiles: csprojFiles.sort((a, b) => a.localeCompare(b)),
    slnFiles: slnFiles.sort((a, b) => a.localeCompare(b)),
    csFiles: csFiles.sort((a, b) => a.localeCompare(b)),
  };
}

interface CsprojInfo {
  name: string;
  rel: string;
  isWeb: boolean;
  isTest: boolean;
  packages: string[];
  projectRefs: string[];
}

function parseCsproj(repoRoot: string, filePath: string): CsprojInfo {
  const content = fs.readFileSync(filePath, 'utf8');
  const name = path.basename(filePath, '.csproj');
  const isWeb = /Sdk="Microsoft\.NET\.Sdk\.Web"/i.test(content);
  const packages: string[] = [];
  const pkgRe = /<PackageReference\s+[^>]*Include="([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = pkgRe.exec(content)) !== null) {
    if (m[1]) packages.push(m[1]);
  }
  const projectRefs: string[] = [];
  const refRe = /<ProjectReference\s+[^>]*Include="([^"]+)"/gi;
  while ((m = refRe.exec(content)) !== null) {
    if (m[1]) projectRefs.push(path.basename(m[1], '.csproj'));
  }
  const isTest =
    /Tests?$/i.test(name) ||
    packages.some((p) => /^(xunit|nunit|mstest|Microsoft\.NET\.Test\.Sdk)/i.test(p));

  return {
    name,
    rel: relPath(repoRoot, filePath),
    isWeb,
    isTest,
    packages: Array.from(new Set(packages)).sort((a, b) => a.localeCompare(b)),
    projectRefs: Array.from(new Set(projectRefs)).sort((a, b) => a.localeCompare(b)),
  };
}

function joinRoute(prefix: string, suffix: string): string {
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
  const cleanSuffix = suffix.replace(/^\/+|\/+$/g, '');
  if (!cleanPrefix && !cleanSuffix) return '/';
  if (!cleanPrefix) return '/' + cleanSuffix;
  if (!cleanSuffix) return '/' + cleanPrefix;
  return '/' + cleanPrefix + '/' + cleanSuffix;
}

interface ParsedDbSet {
  entityName: string;
  propName: string;
}

interface ParsedClass {
  name: string;
  bases: string[];
  attributes: string[];
  body: string;
  rel: string;
  startLine: number;
  endLine: number;
  ctorParams: Array<{ typeName: string; paramName: string }>;
}

function parseClassesInFile(repoRoot: string, absPath: string): { classes: ParsedClass[]; stripped: string; rel: string; lineCount: number } {
  const raw = fs.readFileSync(absPath, 'utf8');
  const stripped = stripComments(raw);
  const rel = relPath(repoRoot, absPath);
  const lineCount = raw.split(/\r?\n/).length;
  const classes: ParsedClass[] = [];

  // Match optional leading attributes + class/record declaration (linear-time, no nested \s* backtracking)
  const classRe = /((?:\[(?:[^\]"]|"[^"]*")*\][ \t\r\n]*)*)(?:(?:public|internal|private|protected)[ \t\r\n]+)?(?:(?:sealed|abstract|partial|static)[ \t\r\n]+)?(?:class|record)[ \t\r\n]+([A-Za-z_][A-Za-z0-9_]*)(?:[ \t]*<[^>]+>)?(?:[ \t]*\(([^)]*)\))?(?:[ \t\r\n]*:[ \t\r\n]*([^{]+))?[ \t\r\n]*\{/g;
  let m: RegExpExecArray | null;
  while ((m = classRe.exec(stripped)) !== null) {
    const attrBlock = m[1] ?? '';
    const className = m[2]!;
    const primaryCtorParams = m[3] ?? '';
    const baseList = m[4] ?? '';
    const openBraceIdx = m.index + m[0].length - 1;
    const { body, endIndex } = extractBraceBlock(stripped, openBraceIdx);

    const attributes: string[] = [];
    const attrRe = /\[((?:[^\]"]|"[^"]*")*)\]/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrBlock)) !== null) {
      if (am[1]) attributes.push(am[1].trim());
    }

    const bases = baseList
      .split(',')
      .map((b) => b.trim().replace(/<.*$/, '').replace(/\s+where\s+.*$/, ''))
      .filter(Boolean);

    const ctorParams: Array<{ typeName: string; paramName: string }> = [];
    const parseParamList = (list: string): void => {
      for (const part of list.split(',')) {
        const cleaned = part.replace(/\[[^\]]+\]/g, '').trim();
        if (!cleaned) continue;
        const pm = /([A-Za-z_][A-Za-z0-9_<>.?]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*=.*)?$/.exec(cleaned);
        if (pm && pm[1] && pm[2]) {
          ctorParams.push({
            typeName: pm[1].replace(/\?$/, '').replace(/<.*$/, ''),
            paramName: pm[2],
          });
        }
      }
    };

    if (primaryCtorParams.trim()) {
      parseParamList(primaryCtorParams);
    }

    const ctorRe = new RegExp(`(?:public|internal)\\s+${className}\\s*\\(([^)]*)\\)`, 'g');
    let cm: RegExpExecArray | null;
    while ((cm = ctorRe.exec(body)) !== null) {
      if (cm[1]) parseParamList(cm[1]);
    }

    classes.push({
      name: className,
      bases,
      attributes,
      body,
      rel,
      startLine: lineNumberAt(stripped, m.index),
      endLine: lineNumberAt(stripped, endIndex),
      ctorParams,
    });
  }

  return { classes, stripped, rel, lineCount };
}

function detectEfTouches(
  body: string,
  dbSetByProp: Map<string, string>,
): { reads: Set<string>; writes: Set<string> } {
  const reads = new Set<string>();
  const writes = new Set<string>();
  if (dbSetByProp.size === 0) return { reads, writes };

  // Match .<DbSetProp>.<Method>(
  const callRe = /\.([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(body)) !== null) {
    const prop = m[1]!;
    const method = m[2]!;
    const entity = dbSetByProp.get(prop);
    if (!entity) continue;
    if (EF_WRITE_OPS.has(method)) {
      writes.add(entity);
    } else if (EF_READ_OPS.has(method)) {
      reads.add(entity);
    }
  }

  // Also detect .<DbSetProp> followed by SaveChanges (e.g. direct modification after fetch)
  return { reads, writes };
}

export function extractDotNet(
  repoRoot: string,
  systemId: string,
  existingNodes: GraphNode[],
): DotNetExtractionResult {
  const discovered = discoverDotNetFiles(repoRoot);
  if (discovered.csprojFiles.length === 0 && discovered.csFiles.length === 0) {
    return { nodes: [], edges: [], diagnostics: [] };
  }

  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const diagnostics: Diagnostic[] = [];

  const addNode = (node: GraphNode): void => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  };
  const addEdge = (edge: GraphEdge): void => {
    if (!edges.has(edge.id)) edges.set(edge.id, edge);
  };

  const csprojs = discovered.csprojFiles.map((f) => parseCsproj(repoRoot, f));
  const webProject = csprojs.find((p) => p.isWeb) ?? csprojs.find((p) => !p.isTest);
  const allPackages = new Set(csprojs.flatMap((p) => p.packages));

  const apiContainerId = 'l2:container:dotnet-api';
  const efSeamId = 'l2:seam:ef-core';

  // Parse all C# files
  const parsedFiles = discovered.csFiles.map((f) => parseClassesInFile(repoRoot, f));
  const allClasses = parsedFiles.flatMap((f) => f.classes);

  // 1. Detect DbContext & DbSet<T> entities
  const dbSetByProp = new Map<string, string>();
  const dbContextNames = new Set<string>();
  const dbContextRefs: Array<{ file: string; startLine: number; endLine: number }> = [];

  for (const cls of allClasses) {
    const isDbContext =
      cls.bases.some((b) => /DbContext$/.test(b)) ||
      /DbSet<[^>]+>/.test(cls.body);
    if (!isDbContext) continue;

    dbContextNames.add(cls.name);
    dbContextRefs.push({ file: cls.rel, startLine: cls.startLine, endLine: cls.endLine });

    const dbSetRe = /DbSet<([A-Za-z_][A-Za-z0-9_]*)>\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    let m: RegExpExecArray | null;
    while ((m = dbSetRe.exec(cls.body)) !== null) {
      const entityName = m[1]!;
      const propName = m[2]!;
      dbSetByProp.set(propName, entityName);
    }
  }

  // Emit EF Core seam & L4 db_entity nodes
  const entityIdByName = new Map<string, string>();
  const classByName = new Map(allClasses.map((c) => [c.name, c]));

  if (dbSetByProp.size > 0) {
    addNode({
      id: efSeamId,
      name: 'EF Core ORM Seam',
      abstractionLevel: 'L2',
      kind: 'seam',
      parentId: systemId,
      contract: {
        summary: `Entity Framework Core DbContext (${Array.from(dbContextNames).join(', ')})`,
        dependencies: Array.from(allPackages).filter((p) => /EntityFrameworkCore|Npgsql/i.test(p)),
      },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: dbContextRefs,
    });
    addEdge(makeEdge(systemId, efSeamId, 'CONTAINS'));

    // Connect EF Core seam to provider-matched datastore if present (or infer from provider package)
    const hasPostgres = Array.from(allPackages).some((p) => /Npgsql/i.test(p));
    const hasSqlServer = Array.from(allPackages).some((p) => /SqlServer/i.test(p));
    const hasSqlite = Array.from(allPackages).some((p) => /Sqlite/i.test(p));
    const expectedProtocol = hasPostgres ? 'PostgreSQL' : hasSqlServer ? 'SQL Server' : hasSqlite ? 'SQLite' : null;

    let datastoreId =
      (expectedProtocol
        ? existingNodes.find(
            (n) =>
              n.kind === 'datastore' &&
              (n.contract.protocol?.toLowerCase() === expectedProtocol.toLowerCase() ||
                n.name.toLowerCase().includes(expectedProtocol.toLowerCase())),
          )?.id
        : undefined) ??
      existingNodes.find((n) => n.kind === 'datastore' && !/redis|cache/i.test(n.name + ' ' + (n.contract.protocol ?? '')))?.id ??
      existingNodes.find((n) => n.kind === 'datastore')?.id ??
      null;
    if (!datastoreId && expectedProtocol) {
      const dbName = expectedProtocol;
      datastoreId = `l1:datastore:${slugify(dbName)}`;
      addNode({
        id: datastoreId,
        name: dbName,
        abstractionLevel: 'L1',
        kind: 'datastore',
        parentId: null,
        contract: { summary: `EF Core datastore (${dbName})`, protocol: dbName },
        sideEffects: emptySideEffects(),
        metrics: emptyMetrics(),
        sourceRefs: [],
      });
    }
    if (datastoreId) {
      addEdge(makeEdge(efSeamId, datastoreId, 'WRITES_ENTITY', 'EF Core'));
    }

    const uniqueEntities = Array.from(new Set(dbSetByProp.values())).sort((a, b) => a.localeCompare(b));
    for (const entityName of uniqueEntities) {
      const entityId = `l4:entity:${slugify(entityName)}`;
      entityIdByName.set(entityName, entityId);
      const modelCls = classByName.get(entityName);
      const fields: string[] = [];
      if (modelCls) {
        const propRe = /public\s+([A-Za-z_][A-Za-z0-9_<>.?]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{\s*get;/g;
        let pm: RegExpExecArray | null;
        while ((pm = propRe.exec(modelCls.body)) !== null) {
          fields.push(`${pm[2]}: ${pm[1]}`);
        }
      }
      addNode({
        id: entityId,
        name: entityName,
        abstractionLevel: 'L4',
        kind: 'db_entity',
        parentId: efSeamId,
        contract: {
          summary: `EF Core entity (${entityName})`,
          fields,
        },
        sideEffects: emptySideEffects(),
        metrics: emptyMetrics(),
        sourceRefs: modelCls
          ? [{ file: modelCls.rel, startLine: modelCls.startLine, endLine: modelCls.endLine }]
          : dbContextRefs.slice(0, 1),
      });
      addEdge(makeEdge(efSeamId, entityId, 'CONTAINS'));
    }
  }

  // 2. Map interfaces to concrete service classes (e.g. ISchedulingService -> SchedulingService)
  const concreteByInterface = new Map<string, ParsedClass>();
  const serviceClasses: ParsedClass[] = [];

  for (const cls of allClasses) {
    const isController =
      cls.attributes.some((a) => /^ApiController\b/.test(a)) ||
      cls.bases.some((b) => b === 'ControllerBase' || b === 'Controller') ||
      cls.name.endsWith('Controller');
    const isDbContext = dbContextNames.has(cls.name);
    const isEntity = entityIdByName.has(cls.name);

    if (isController || isDbContext || isEntity) continue;

    for (const base of cls.bases) {
      if (/^I[A-Z]/.test(base)) {
        concreteByInterface.set(base, cls);
      }
    }

    const isServiceOrValidator =
      /(Service|Validator|Engine|Policy|Rule|Handler|Repository|Manager|Calculator)$/i.test(cls.name) ||
      /(Services|Domain|Validators|Rules|Application)\//i.test(cls.rel) ||
      cls.bases.some((b) => /^I[A-Z]/.test(b));

    if (isServiceOrValidator) {
      serviceClasses.push(cls);
    }
  }

  // Emit L4 service / rule_validator nodes
  const serviceNodeIdByType = new Map<string, string>();
  for (const cls of serviceClasses) {
    const isValidator = /(Validator|Rule|Policy|Conflict|Guard)/i.test(cls.name) || /(Validators|Rules)\//i.test(cls.rel);
    const nodeId = `l4:${isValidator ? 'validator' : 'service'}:dotnet-${slugify(cls.name)}`;
    serviceNodeIdByType.set(cls.name, nodeId);
    for (const base of cls.bases) {
      if (/^I[A-Z]/.test(base)) {
        serviceNodeIdByType.set(base, nodeId);
      }
    }

    const ef = detectEfTouches(cls.body, dbSetByProp);
    const sideEffects = emptySideEffects();
    sideEffects.readsDb = Array.from(ef.reads).sort((a, b) => a.localeCompare(b));
    sideEffects.writesDb = Array.from(ef.writes).sort((a, b) => a.localeCompare(b));

    // Extract public method names
    const exports: string[] = [];
    const methodRe = /public\s+(?:async\s+)?(?:virtual\s+)?(?:override\s+)?[A-Za-z_][A-Za-z0-9_<>.?,\s]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let mm: RegExpExecArray | null;
    while ((mm = methodRe.exec(cls.body)) !== null) {
      if (mm[1] && mm[1] !== cls.name) exports.push(mm[1]);
    }

    addNode({
      id: nodeId,
      name: cls.name,
      abstractionLevel: 'L4',
      kind: isValidator ? 'rule_validator' : 'service',
      parentId: apiContainerId,
      contract: {
        summary: isValidator ? `C# domain validator (${cls.rel})` : `C# service (${cls.rel})`,
        exports: Array.from(new Set(exports)).sort((a, b) => a.localeCompare(b)),
      },
      sideEffects,
      metrics: emptyMetrics(),
      sourceRefs: [{ file: cls.rel, startLine: cls.startLine, endLine: cls.endLine }],
    });

    for (const entityName of ef.reads) {
      const entId = entityIdByName.get(entityName);
      if (entId) addEdge(makeEdge(nodeId, entId, 'READS_ENTITY'));
    }
    for (const entityName of ef.writes) {
      const entId = entityIdByName.get(entityName);
      if (entId) addEdge(makeEdge(nodeId, entId, 'WRITES_ENTITY'));
    }
  }

  // Wire service -> injected service edges
  for (const cls of serviceClasses) {
    const srcId = serviceNodeIdByType.get(cls.name);
    if (!srcId) continue;
    for (const param of cls.ctorParams) {
      const tgtId = serviceNodeIdByType.get(param.typeName);
      if (tgtId && tgtId !== srcId) {
        addEdge(makeEdge(srcId, tgtId, 'CALLS_INTERNAL'));
      }
    }
  }

  // 3. Extract ASP.NET Core Controllers & Action Endpoints
  let hasApiEndpoints = false;

  for (const cls of allClasses) {
    const isController =
      cls.attributes.some((a) => /^ApiController\b/.test(a)) ||
      cls.bases.some((b) => b === 'ControllerBase' || b === 'Controller') ||
      cls.name.endsWith('Controller');
    if (!isController) continue;

    const controllerShort = cls.name.replace(/Controller$/, '').toLowerCase();
    let routePrefix = '';
    for (const attr of cls.attributes) {
      const rm = /^Route\s*\(\s*"([^"]+)"\s*\)/.exec(attr);
      if (rm && rm[1]) {
        routePrefix = rm[1].replace(/\[controller\]/gi, controllerShort);
      }
    }
    const classAuth = cls.attributes
      .filter((a) => /^Authorize\b/.test(a))
      .map((a) => a);

    // Find action methods with [HttpGet/Post/Put/Patch/Delete(...)] (linear-time, no nested \s* backtracking)
    const actionRe = /((?:\[(?:[^\]"]|"[^"]*")*\][ \t\r\n]*)+)(?:public[ \t\r\n]+)?(?:async[ \t\r\n]+)?[A-Za-z_][A-Za-z0-9_<>.?, ]*[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(([^)]*)\)[ \t\r\n]*\{/g;
    let am: RegExpExecArray | null;
    while ((am = actionRe.exec(cls.body)) !== null) {
      const attrBlock = am[1] ?? '';
      const actionName = am[2]!;
      const paramsStr = am[3] ?? '';
      const openBraceIdx = am.index + am[0].length - 1;
      const { body: methodBody } = extractBraceBlock(cls.body, openBraceIdx);

      const httpRe = /\[Http(Get|Post|Put|Patch|Delete)(?:\s*\(\s*"([^"]*)"\s*\))?\s*\]/gi;
      let hm: RegExpExecArray | null;
      while ((hm = httpRe.exec(attrBlock)) !== null) {
        const verb = hm[1]!.toUpperCase();
        const subRoute = hm[2] ?? '';
        const fullPath = joinRoute(routePrefix, subRoute).replace(/\[action\]/gi, actionName.toLowerCase());

        const methodAuth: string[] = [...classAuth];
        const authRe = /\[(Authorize[^\]]*)\]/g;
        let authM: RegExpExecArray | null;
        while ((authM = authRe.exec(attrBlock)) !== null) {
          if (authM[1]) methodAuth.push(authM[1]);
        }

        const ef = detectEfTouches(methodBody, dbSetByProp);
        const sideEffects = emptySideEffects();
        sideEffects.readsDb = Array.from(ef.reads).sort((a, b) => a.localeCompare(b));
        sideEffects.writesDb = Array.from(ef.writes).sort((a, b) => a.localeCompare(b));

        const nodeId = `l4:api:dotnet-${verb.toLowerCase()}-${slugify(fullPath)}`;
        hasApiEndpoints = true;

        addNode({
          id: nodeId,
          name: `${verb} ${fullPath}`,
          abstractionLevel: 'L4',
          kind: 'api_endpoint',
          parentId: apiContainerId,
          contract: {
            summary: `ASP.NET Core action (${cls.name}.${actionName})`,
            method: verb,
            path: fullPath,
            auth: methodAuth.length > 0 ? Array.from(new Set(methodAuth)) : undefined,
            inputs: paramsStr
              .split(',')
              .map((p) => p.replace(/\[[^\]]+\]/g, '').trim())
              .filter(Boolean),
          },
          sideEffects,
          metrics: emptyMetrics(),
          sourceRefs: [{ file: cls.rel, startLine: cls.startLine, endLine: cls.endLine }],
        });

        // Wire controller's injected services that are referenced in methodBody (or all if small)
        for (const param of cls.ctorParams) {
          const tgtId = serviceNodeIdByType.get(param.typeName);
          if (!tgtId) continue;
          const fieldPattern = new RegExp(`\\b_?${param.paramName}\\b`);
          if (fieldPattern.test(methodBody) || cls.ctorParams.length === 1) {
            addEdge(makeEdge(nodeId, tgtId, 'CALLS_INTERNAL'));
          }
        }

        for (const entityName of ef.reads) {
          const entId = entityIdByName.get(entityName);
          if (entId) addEdge(makeEdge(nodeId, entId, 'READS_ENTITY'));
        }
        for (const entityName of ef.writes) {
          const entId = entityIdByName.get(entityName);
          if (entId) addEdge(makeEdge(nodeId, entId, 'WRITES_ENTITY'));
        }
      }
    }
  }

  // 4. Extract Minimal API endpoints (project-wide MapGroup chains + MapGet/MapPost/MapPut/MapPatch/MapDelete)
  const globalRootGroups = new Map<string, string>();
  const globalGroupDefRe = /(?:var|[A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\.MapGroup\s*\(\s*"([^"]*)"\s*\)/g;
  for (const pf of parsedFiles) {
    let gm: RegExpExecArray | null;
    while ((gm = globalGroupDefRe.exec(pf.stripped)) !== null) {
      const lhs = gm[1]!;
      const rhs = gm[2]!;
      const seg = gm[3]!;
      if (/^(app|builder|routes|endpoints)$/i.test(rhs) && seg) {
        globalRootGroups.set(lhs, seg);
      }
    }
  }

  for (const pf of parsedFiles) {
    const groupPrefixes = new Map<string, string>(globalRootGroups);
    const groupRe = /(?:var|[A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\.MapGroup\s*\(\s*(?:"([^"]*)"|string\.Empty)\s*\)/g;
    let gm: RegExpExecArray | null;
    while ((gm = groupRe.exec(pf.stripped)) !== null) {
      const lhs = gm[1]!;
      const rhs = gm[2]!;
      const seg = gm[3] ?? '';
      const parentPrefix = groupPrefixes.get(rhs) ?? '';
      groupPrefixes.set(lhs, joinRoute(parentPrefix, seg));
    }

    const mapRe = /([A-Za-z_][A-Za-z0-9_]*)\.Map(Get|Post|Put|Patch|Delete)\s*\(\s*"([^"]*)"/g;
    let mm: RegExpExecArray | null;
    while ((mm = mapRe.exec(pf.stripped)) !== null) {
      const receiver = mm[1]!;
      const verb = mm[2]!.toUpperCase();
      const rawRoute = mm[3]!;
      const prefix = groupPrefixes.get(receiver) ?? '';
      const fullPath = joinRoute(prefix, rawRoute);
      const line = lineNumberAt(pf.stripped, mm.index);

      const nodeId = `l4:api:dotnet-${verb.toLowerCase()}-${slugify(fullPath)}`;
      hasApiEndpoints = true;

      addNode({
        id: nodeId,
        name: `${verb} ${fullPath}`,
        abstractionLevel: 'L4',
        kind: 'api_endpoint',
        parentId: apiContainerId,
        contract: {
          summary: `ASP.NET Core Minimal API (${pf.rel})`,
          method: verb,
          path: fullPath,
        },
        sideEffects: emptySideEffects(),
        metrics: emptyMetrics(),
        sourceRefs: [{ file: pf.rel, startLine: line, endLine: line }],
      });
    }
  }

  // Emit L2 ASP.NET Core API container if we found web project, endpoints, or services
  if (webProject || hasApiEndpoints || serviceClasses.length > 0) {
    const label = webProject ? `${webProject.name} (ASP.NET Core)` : 'ASP.NET Core API';
    addNode({
      id: apiContainerId,
      name: label,
      abstractionLevel: 'L2',
      kind: 'container',
      parentId: systemId,
      contract: {
        summary: webProject
          ? `.NET project ${webProject.name} (${webProject.rel})`
          : 'ASP.NET Core backend API',
        dependencies: webProject?.packages ?? Array.from(allPackages).sort((a, b) => a.localeCompare(b)),
      },
      sideEffects: emptySideEffects(),
      metrics: emptyMetrics(),
      sourceRefs: webProject ? [{ file: webProject.rel, startLine: 1, endLine: 1 }] : [],
    });
    addEdge(makeEdge(systemId, apiContainerId, 'CONTAINS'));

    for (const node of nodes.values()) {
      if (node.abstractionLevel === 'L4' && node.parentId === apiContainerId) {
        addEdge(makeEdge(apiContainerId, node.id, 'CONTAINS'));
      }
    }
  }

  return {
    nodes: Array.from(nodes.values()),
    edges: Array.from(edges.values()),
    diagnostics,
  };
}
