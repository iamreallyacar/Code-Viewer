import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeRepository, serializeGraph } from '../src/index.js';

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-dotnet-'));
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
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('.NET / ASP.NET Core / EF Core + OpenAPI seam stitcher', () => {
  it('extracts .NET projects, controllers, Minimal APIs, DI services, EF Core entities, and stitches React <-> OpenAPI <-> C#', () => {
    const repo = createFixture({
      'backend/Scheduling.Api/Scheduling.Api.csproj': `
<Project Sdk="Microsoft.NET.Sdk.Web">
  <ItemGroup>
    <PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" Version="9.0.0" />
    <PackageReference Include="Swashbuckle.AspNetCore" Version="7.0.0" />
  </ItemGroup>
</Project>
`,
      'backend/Scheduling.Api/Data/SchedulingDbContext.cs': `
using Microsoft.EntityFrameworkCore;

public class SchedulingDbContext : DbContext
{
    public DbSet<Lot> Lots { get; set; } = null!;
    public DbSet<ScheduleSlot> ScheduleSlots { get; set; } = null!;
}

public class Lot
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
}

public class ScheduleSlot
{
    public Guid Id { get; set; }
    public Guid LotId { get; set; }
    public string Status { get; set; } = "Planned";
}
`,
      'backend/Scheduling.Api/Validators/ConflictValidator.cs': `
public interface IConflictValidator
{
    bool HasConflict(Guid lotId);
}

public class ConflictValidator : IConflictValidator
{
    private readonly SchedulingDbContext _db;
    public ConflictValidator(SchedulingDbContext db) { _db = db; }
    public bool HasConflict(Guid lotId)
    {
        return _db.ScheduleSlots.Any(s => s.LotId == lotId);
    }
}
`,
      'backend/Scheduling.Api/Services/SchedulingService.cs': `
public interface ISchedulingService
{
    Task<ScheduleSlot> ScheduleLotAsync(Guid lotId);
}

public class SchedulingService : ISchedulingService
{
    private readonly SchedulingDbContext _db;
    private readonly IConflictValidator _validator;

    public SchedulingService(SchedulingDbContext db, IConflictValidator validator)
    {
        _db = db;
        _validator = validator;
    }

    public async Task<ScheduleSlot> ScheduleLotAsync(Guid lotId)
    {
        var lot = await _db.Lots.FindAsync(lotId);
        _validator.HasConflict(lotId);
        var slot = new ScheduleSlot { LotId = lotId };
        _db.ScheduleSlots.Add(slot);
        return slot;
    }
}
`,
      'backend/Scheduling.Api/Controllers/LotsController.cs': `
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

[ApiController]
[Authorize]
[Route("api/v1/[controller]")]
public class LotsController : ControllerBase
{
    private readonly ISchedulingService _schedulingService;

    public LotsController(ISchedulingService schedulingService)
    {
        _schedulingService = schedulingService;
    }

    [HttpGet]
    public IActionResult ListLots()
    {
        return Ok();
    }

    [HttpPost("{id:guid}/schedule")]
    public async Task<IActionResult> ScheduleLot(Guid id)
    {
        var result = await _schedulingService.ScheduleLotAsync(id);
        return Ok(result);
    }
}
`,
      'backend/Scheduling.Api/Program.cs': `
var app = WebApplication.Create();
var v1 = app.MapGroup("/api/v1");
v1.MapGet("/health", () => "ok");
`,
      'contracts/openapi.yaml': `
openapi: 3.0.3
info:
  title: Scheduling API
  version: 1.0.0
paths:
  /api/v1/lots:
    get:
      summary: List all lots
      responses:
        '200':
          description: OK
  /api/v1/lots/{id}/schedule:
    post:
      summary: Schedule a lot
      parameters:
        - name: id
          in: path
      responses:
        '200':
          description: Scheduled
`,
      'frontend/src/components/LotsBoard.tsx': `
'use client';
export async function loadLots() {
  return fetch('/api/v1/lots');
}
export async function scheduleLot(lotId: string) {
  return fetch(\`/api/v1/lots/\${lotId}/schedule\`, { method: 'POST' });
}
`,
    });

    const g1 = analyzeRepository(repo);
    const g2 = analyzeRepository(repo);

    // Deterministic serialization
    expect(serializeGraph(g1)).toBe(serializeGraph(g2));

    // L1 datastore inferred from Npgsql package
    expect(g1.nodes.some((n) => n.kind === 'datastore' && n.name === 'PostgreSQL')).toBe(true);

    // L2 containers & seams
    expect(g1.nodes.some((n) => n.id === 'l2:container:dotnet-api')).toBe(true);
    expect(g1.nodes.some((n) => n.id === 'l2:seam:ef-core')).toBe(true);
    expect(g1.nodes.some((n) => n.id === 'l2:seam:openapi')).toBe(true);

    // L4 entities, services, validators, endpoints
    const lotEntity = g1.nodes.find((n) => n.kind === 'db_entity' && n.name === 'Lot');
    const slotEntity = g1.nodes.find((n) => n.kind === 'db_entity' && n.name === 'ScheduleSlot');
    expect(lotEntity).toBeDefined();
    expect(slotEntity).toBeDefined();

    const serviceNode = g1.nodes.find((n) => n.kind === 'service' && n.name === 'SchedulingService');
    const validatorNode = g1.nodes.find((n) => n.kind === 'rule_validator' && n.name === 'ConflictValidator');
    expect(serviceNode).toBeDefined();
    expect(validatorNode).toBeDefined();

    const scheduleEp = g1.nodes.find(
      (n) => n.kind === 'api_endpoint' && n.contract.method === 'POST' && n.contract.path === '/api/v1/lots/{id:guid}/schedule',
    );
    const healthEp = g1.nodes.find(
      (n) => n.kind === 'api_endpoint' && n.contract.method === 'GET' && n.contract.path === '/api/v1/health',
    );
    expect(scheduleEp).toBeDefined();
    expect(healthEp).toBeDefined();

    const openApiSchedule = g1.nodes.find(
      (n) => n.kind === 'seam' && n.abstractionLevel === 'L4' && n.contract.method === 'POST' && n.contract.path === '/api/v1/lots/{id}/schedule',
    );
    expect(openApiSchedule).toBeDefined();

    const frontendNode = g1.nodes.find((n) => n.name === 'LotsBoard');
    expect(frontendNode).toBeDefined();

    // Cross-language stitching edges
    expect(
      g1.edges.some((e) => e.source === frontendNode!.id && e.target === openApiSchedule!.id && e.kind === 'CONSUMES_CONTRACT'),
    ).toBe(true);
    expect(
      g1.edges.some((e) => e.source === frontendNode!.id && e.target === scheduleEp!.id && e.kind === 'CALLS_HTTP'),
    ).toBe(true);
    expect(
      g1.edges.some((e) => e.source === scheduleEp!.id && e.target === openApiSchedule!.id && e.kind === 'IMPLEMENTS_CONTRACT'),
    ).toBe(true);

    // DI & EF Core edges
    expect(
      g1.edges.some((e) => e.source === scheduleEp!.id && e.target === serviceNode!.id && e.kind === 'CALLS_INTERNAL'),
    ).toBe(true);
    expect(
      g1.edges.some((e) => e.source === serviceNode!.id && e.target === validatorNode!.id && e.kind === 'CALLS_INTERNAL'),
    ).toBe(true);
    expect(
      g1.edges.some((e) => e.source === serviceNode!.id && e.target === lotEntity!.id && e.kind === 'READS_ENTITY'),
    ).toBe(true);
    expect(
      g1.edges.some((e) => e.source === serviceNode!.id && e.target === slotEntity!.id && e.kind === 'WRITES_ENTITY'),
    ).toBe(true);

    // No unmatched/orphaned warnings when all non-health routes match
    expect(g1.diagnostics.filter((d) => d.code === 'UNMATCHED_HTTP_CALL')).toHaveLength(0);
    expect(g1.diagnostics.filter((d) => d.code === 'ORPHANED_API_ENDPOINT')).toHaveLength(0);
    expect(g1.diagnostics.filter((d) => d.code === 'UNIMPLEMENTED_OPENAPI_OPERATION')).toHaveLength(0);
  });

  it('surfaces diagnostics for unmatched frontend HTTP calls, orphaned backend endpoints, and unimplemented OpenAPI operations', () => {
    const repo = createFixture({
      'backend/Api.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`,
      'backend/Controllers/OrdersController.cs': `
[ApiController]
[Route("api/v1/[controller]")]
public class OrdersController : ControllerBase
{
    [HttpGet]
    public IActionResult List() { return Ok(); }

    [HttpDelete("{id}")]
    public IActionResult Delete(string id) { return NoContent(); }
}
`,
      'contracts/openapi.json': JSON.stringify({
        openapi: '3.0.1',
        info: { title: 'Orders API', version: '1.0.0' },
        paths: {
          '/api/v1/orders': { get: { summary: 'List orders' } },
          '/api/v1/orders/export': { post: { summary: 'Export orders' } },
        },
      }),
      'frontend/src/components/OrdersPage.tsx': `
'use client';
export async function run() {
  await fetch('/api/v1/orders');
  await fetch('/api/v1/does-not-exist', { method: 'POST' });
}
`,
    });

    const graph = analyzeRepository(repo);
    const codes = graph.diagnostics.map((d) => d.code);

    expect(codes).toContain('UNMATCHED_HTTP_CALL');
    expect(codes).toContain('ORPHANED_API_ENDPOINT');
    expect(codes).toContain('UNIMPLEMENTED_OPENAPI_OPERATION');
  });
});
