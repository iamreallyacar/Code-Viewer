import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeRepository, serializeGraph } from '../src/index.js';

const tempDirs: string[] = [];

function createFixtureRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-rules-tests-'));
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
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Slice 5: Rules & Verification static analysis', () => {
  it('scores high-branching domain logic higher than CRUD pass-through and ignores comments/strings', () => {
    const repo = createFixtureRepo({
      'package.json': JSON.stringify({ name: 'shop', dependencies: { next: '15.0.0' } }),
      'src/services/pricingValidator.ts': [
        '// if (fake) && (ignored) || throw new Error("if (nope)")',
        'export function validateOrderPricing(total: number, coupon?: string, isVip?: boolean) {',
        '  if (total <= 0) throw new Error("invalid");',
        '  if (coupon && coupon.startsWith("VIP") && !isVip) {',
        '    throw new Error("vip only");',
        '  }',
        '  const discount = isVip ? 0.2 : coupon ? 0.1 : 0;',
        '  if (discount > 0.15 || total > 1000) {',
        '    return total * (1 - discount);',
        '  }',
        '  return total;',
        '}',
      ].join('\n'),
      'src/app/api/health/route.ts': [
        'export async function GET() {',
        '  return Response.json({ ok: true });',
        '}',
      ].join('\n'),
    });

    const graph = analyzeRepository(repo);
    const validator = graph.nodes.find((n) => n.name.toLowerCase().includes('pricingvalidator'));
    const health = graph.nodes.find((n) => n.contract.path === '/api/health');

    expect(validator).toBeDefined();
    expect(health).toBeDefined();
    expect(validator!.metrics.branchDensity).toBeGreaterThanOrEqual(8);
    expect(health!.metrics.branchDensity).toBe(0);
  });

  it('indexes unit, integration, and E2E tests into TESTS edges and testTouchCount deterministically', () => {
    const repo = createFixtureRepo({
      'package.json': JSON.stringify({ name: 'shop', dependencies: { next: '15.0.0' } }),
      'src/services/pricingValidator.ts': [
        'export function validateOrderPricing(total: number) {',
        '  if (total <= 0) throw new Error("invalid");',
        '  return total;',
        '}',
      ].join('\n'),
      'src/app/api/checkout/route.ts': [
        'export async function POST() {',
        '  return Response.json({ ok: true });',
        '}',
      ].join('\n'),
      'src/app/api/untested/route.ts': [
        'export async function GET() {',
        '  return Response.json({ ok: true });',
        '}',
      ].join('\n'),
      'tests/pricingValidator.test.ts': [
        "import { validateOrderPricing } from '../src/services/pricingValidator';",
        'test("validates", () => { expect(validateOrderPricing(10)).toBe(10); });',
      ].join('\n'),
      'e2e/checkout.spec.ts': [
        "import { test } from '@playwright/test';",
        'test("checkout flow", async ({ page }) => {',
        '  await page.request.post("/api/checkout");',
        '});',
      ].join('\n'),
      'backend/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>',
      'backend/Controllers/LotsController.cs': [
        'using Microsoft.AspNetCore.Mvc;',
        '[ApiController]',
        '[Route("api/v1/lots")]',
        'public class LotsController : ControllerBase {',
        '  [HttpGet]',
        '  public IActionResult List() { return Ok(); }',
        '}',
      ].join('\n'),
      'backend/Tests/LotsIntegrationTests.cs': [
        'using Testcontainers.PostgreSql;',
        'public class LotsIntegrationTests {',
        '  public void FetchesLots() { var url = "/api/v1/lots"; }',
        '}',
      ].join('\n'),
    });

    const graph1 = analyzeRepository(repo);
    const graph2 = analyzeRepository(repo);
    expect(serializeGraph(graph1)).toBe(serializeGraph(graph2));

    const testEdges = graph1.edges.filter((e) => e.kind === 'TESTS');
    expect(testEdges.length).toBeGreaterThanOrEqual(3);

    const validator = graph1.nodes.find(
      (n) => !n.id.startsWith('l4:test:') && n.name.toLowerCase().includes('pricingvalidator'),
    )!;
    const checkout = graph1.nodes.find((n) => n.contract.path === '/api/checkout')!;
    const untested = graph1.nodes.find((n) => n.contract.path === '/api/untested')!;
    const lots = graph1.nodes.find((n) => n.contract.path === '/api/v1/lots')!;

    expect(validator.metrics.testTouchCount).toBeGreaterThanOrEqual(1);
    expect(checkout.metrics.testTouchCount).toBeGreaterThanOrEqual(1);
    expect(lots.metrics.testTouchCount).toBeGreaterThanOrEqual(1);
    expect(untested.metrics.testTouchCount).toBe(0);

    expect(testEdges.some((e) => e.target === validator.id && e.label === 'unit')).toBe(true);
    expect(testEdges.some((e) => e.target === checkout.id && e.label === 'e2e')).toBe(true);
    expect(testEdges.some((e) => e.target === lots.id && e.label === 'integration')).toBe(true);
  });
});
