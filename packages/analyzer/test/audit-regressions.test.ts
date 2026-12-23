import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeRepository } from '../src/analyze.js';

const tempDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-audit-'));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Whole-Version Audit Regressions (Analyzer)', () => {
  it('throws on nonexistent repository path (V-06)', () => {
    expect(() => analyzeRepository('/tmp/strata-definitely-does-not-exist-99999')).toThrow(/does not exist/i);
  });

  it('resolves cross-file .NET Minimal API MapGroup prefixes and typed requestApi calls (V-07, V-08)', () => {
    const repo = makeTempRepo({
      'Api/Api.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" Version="8.0.0" /></ItemGroup></Project>`,
      'Api/Program.cs': `var api = app.MapGroup("/api/v1");\napi.MapHolidays();`,
      'Api/HolidayEndpoints.cs': `public static class HolidayEndpoints { public static void MapHolidays(IEndpointRouteBuilder api) { var holidays = api.MapGroup("/holidays"); holidays.MapGet("/{id:int}", () => "ok"); } }`,
      'openapi.yaml': `openapi: 3.0.3\ninfo:\n  title: Scheduling\npaths:\n  /api/v1/holidays/{id}:\n    get:\n      summary: Get holiday\n`,
      'frontend/src/api/generated/endpoints.gen.ts': `export function getHoliday(id: number) { return requestApi('GET', { url: \`/api/v1/holidays/\${id}\` }); }`,
    });

    const graph = analyzeRepository(repo);
    const ep = graph.nodes.find((n) => n.kind === 'api_endpoint' && n.contract.path === '/api/v1/holidays/{id:int}');
    expect(ep).toBeDefined();
    expect(graph.edges.some((e) => e.kind === 'IMPLEMENTS_CONTRACT')).toBe(true);
    expect(graph.edges.some((e) => e.kind === 'CONSUMES_CONTRACT')).toBe(true);
  });

  it('prevents slug ID collisions for hyphenated vs nested TS files (V-09)', () => {
    const repo = makeTempRepo({
      'src/lib/foo-bar.ts': `export function a() { return 1; }`,
      'src/lib/foo/bar.ts': `export function b() { return 2; }`,
    });
    const graph = analyzeRepository(repo);
    const services = graph.nodes.filter((n) => n.kind === 'service');
    expect(services).toHaveLength(2);
    expect(new Set(services.map((s) => s.id)).size).toBe(2);
  });

  it('handles comment-heavy and stacked-attribute C# files without catastrophic backtracking (V-10)', () => {
    const attrs = Array.from({ length: 25 }, (_, i) => `[Attr${i}]`).join('\n');
    const comment = `/* ${'x'.repeat(4000)} */\n`;
    const repo = makeTempRepo({
      'Api/Api.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`,
      'Api/HeavyController.cs': `${comment}${attrs}\npublic class HeavyController : ControllerBase { [HttpGet("ping")] public string Ping() { return "pong"; } }`,
    });
    const start = Date.now();
    const graph = analyzeRepository(repo);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(graph.nodes.some((n) => n.kind === 'api_endpoint')).toBe(true);
  });

  it('does not falsely stitch mismatched HTTP verbs and emits UNMATCHED_HTTP_CALL (V-13)', () => {
    const repo = makeTempRepo({
      'app/api/orders/route.ts': `export async function GET() { return Response.json([]); }`,
      'app/orders/page.tsx': `'use client';\nexport default function OrdersPage() { fetch('/api/orders', { method: 'DELETE' }); return null; }`,
    });
    const graph = analyzeRepository(repo);
    expect(graph.edges.some((e) => e.kind === 'CALLS_HTTP' && e.label?.includes('DELETE'))).toBe(false);
    expect(graph.diagnostics.some((d) => d.code === 'UNMATCHED_HTTP_CALL')).toBe(true);
  });

  it('classifies DATABASE_URL postgresql:// as PostgreSQL without duplicate generic Database (V-15)', () => {
    const repo = makeTempRepo({
      '.env.example': `DATABASE_URL="postgresql://user:pass@localhost:5432/mydb"\n`,
      'docker-compose.yml': `services:\n  db:\n    image: postgres:16\n`,
    });
    const graph = analyzeRepository(repo);
    const datastores = graph.nodes.filter((n) => n.kind === 'datastore');
    expect(datastores).toHaveLength(1);
    expect(datastores[0]?.contract.protocol).toBe('PostgreSQL');
  });

  it('discovers OpenAPI specs with >512-byte leading comments and warns on missing paths (V-17)', () => {
    const longHeader = `# ${'header '.repeat(120)}\n`;
    const repo = makeTempRepo({
      'docs/spec.yaml': `${longHeader}openapi: 3.0.3\ninfo:\n  title: LongHeader\npaths:\n  /api/health:\n    get:\n      summary: ok\n`,
      'docs/broken.yaml': `openapi: 3.0.3\ninfo:\n  title: Broken\n`,
    });
    const graph = analyzeRepository(repo);
    expect(graph.nodes.some((n) => n.kind === 'seam' && n.id === 'l2:seam:openapi')).toBe(true);
    expect(graph.diagnostics.some((d) => d.code === 'OPENAPI_PARSE_ERROR')).toBe(true);
  });
});
