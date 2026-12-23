import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeRepository, serializeGraph } from '../src/index.js';

const tempDirs: string[] = [];

function createNextPrismaFixture(withConfig = false): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-slice1-'));
  tempDirs.push(dir);

  const write = (rel: string, content: string) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  };

  write(
    'package.json',
    JSON.stringify({
      name: 'demo-ecommerce',
      dependencies: { next: '^15.0.0', react: '^19.0.0', '@prisma/client': '^6.0.0', stripe: '^17.0.0' },
    }),
  );

  write(
    'prisma/schema.prisma',
    `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum OrderStatus {
  PENDING
  PAID
  SHIPPED
}

model Product {
  id    String @id
  name  String
  price Int
}

model Order {
  id     String      @id
  status OrderStatus
  total  Int
}
`.trim(),
  );

  write(
    'src/lib/logger.ts',
    `
export function logEvent(msg: string) {
  return msg;
}
`.trim(),
  );

  write(
    'src/app/products/page.tsx',
    `
'use client';
import { logEvent } from '@/lib/logger';
export default function ProductsPage() {
  logEvent('view');
  fetch('/api/products');
  return null;
}
`.trim(),
  );

  write(
    'src/app/api/products/route.ts',
    `
import { logEvent } from '@/lib/logger';
export async function GET() {
  logEvent('list');
  const items = await prisma.product.findMany();
  return Response.json(items);
}
`.trim(),
  );

  write(
    'src/app/checkout/page.tsx',
    `
'use client';
import { logEvent } from '@/lib/logger';
export default function CheckoutPage() {
  logEvent('checkout');
  fetch('/api/checkout', { method: 'POST' });
  return null;
}
`.trim(),
  );

  write(
    'src/app/api/checkout/route.ts',
    `
import Stripe from 'stripe';
import { logEvent } from '@/lib/logger';
export async function POST() {
  logEvent('pay');
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
  await prisma.order.create({ data: { total: 100, status: 'PENDING' } });
  return Response.json({ ok: true, stripe });
}
`.trim(),
  );

  write(
    'src/app/api/orders/route.ts',
    `
import { logEvent } from '@/lib/logger';
export async function PATCH() {
  logEvent('update-order');
  await prisma.order.update({ where: { id: '1' }, data: { status: 'PAID' } });
  return Response.json({ ok: true });
}
`.trim(),
  );

  write(
    'src/app/api/webhooks/stripe/route.ts',
    `
import Stripe from 'stripe';
export async function POST() {
  const key = process.env.STRIPE_WEBHOOK_SECRET;
  await prisma.order.update({ where: { id: '1' }, data: { status: 'PAID' } });
  return Response.json({ ok: Boolean(key && Stripe) });
}
`.trim(),
  );

  if (withConfig) {
    write(
      'strata.config.json',
      JSON.stringify({
        capabilities: {
          checkout: { name: 'Checkout & Payments', match: ['/checkout', '/api/checkout'] },
        },
      }),
    );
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

describe('Strata Slice 1 TypeScript / Next.js / Prisma Extractor', () => {
  it('extracts Next.js routes, API handlers, Prisma entities, Stripe webhook seam, and edges', () => {
    const fixture = createNextPrismaFixture(false);
    const graph = analyzeRepository(fixture);

    const nodeIds = new Set(graph.nodes.map((n) => n.id));
    // L1 & L2
    expect(nodeIds.has('l1:datastore:postgresql')).toBe(true);
    expect(nodeIds.has('l1:external:stripe')).toBe(true);
    expect(nodeIds.has('l2:container:client-ui')).toBe(true);
    expect(nodeIds.has('l2:container:server-api')).toBe(true);
    expect(nodeIds.has('l2:seam:prisma-orm')).toBe(true);
    expect(nodeIds.has('l2:seam:stripe-webhook')).toBe(true);

    // L4 entities & routes
    expect(nodeIds.has('l4:entity:product')).toBe(true);
    expect(nodeIds.has('l4:entity:order')).toBe(true);
    expect(nodeIds.has('l4:ui:checkout')).toBe(true);
    expect(nodeIds.has('l4:api:post-api-checkout')).toBe(true);
    expect(nodeIds.has('l4:api:post-api-webhooks-stripe')).toBe(true);

    // L4 edges: fetch -> CALLS_HTTP, Prisma -> READS_ENTITY / WRITES_ENTITY / MUTATES_STATE, Stripe -> CALLS_EXTERNAL
    expect(
      graph.edges.some(
        (e) => e.source === 'l4:ui:checkout' && e.target === 'l4:api:post-api-checkout' && e.kind === 'CALLS_HTTP',
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) => e.source === 'l4:api:get-api-products' && e.target === 'l4:entity:product' && e.kind === 'READS_ENTITY',
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) => e.source === 'l4:api:post-api-checkout' && e.target === 'l4:entity:order' && e.kind === 'WRITES_ENTITY',
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) => e.source === 'l4:api:patch-api-orders' && e.target === 'l4:entity:order' && e.kind === 'MUTATES_STATE',
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) =>
          e.source === 'l4:api:post-api-checkout' && e.target === 'l1:external:stripe' && e.kind === 'CALLS_EXTERNAL',
      ),
    ).toBe(true);
  });

  it('groups L3 capabilities by route anchor, detects Shared Kernel, supports strata.config.json, and rolls up edges', () => {
    const fixture = createNextPrismaFixture(true);
    const graph = analyzeRepository(fixture);

    // strata.config.json override
    const checkoutCap = graph.nodes.find((n) => n.id === 'l3:capability:checkout');
    expect(checkoutCap).toBeDefined();
    expect(checkoutCap?.name).toBe('Checkout & Payments');

    // Shared Kernel detection (logger is imported by products, checkout, and orders = 3+ capabilities)
    const loggerNode = graph.nodes.find((n) => n.name === 'logger');
    expect(loggerNode?.parentId).toBe('l3:capability:shared-kernel');

    // Deterministic edge rollup: L2 server-api -> L2 prisma-orm WRITES_ENTITY
    const rolledWrite = graph.edges.find(
      (e) =>
        e.source === 'l2:container:server-api' &&
        e.target === 'l2:seam:prisma-orm' &&
        e.kind === 'WRITES_ENTITY',
    );
    expect(rolledWrite).toBeDefined();
    expect(rolledWrite?.aggregatedCount).toBeGreaterThanOrEqual(2);

    // Deterministic serialization across repeated runs
    const run1 = serializeGraph(analyzeRepository(fixture));
    const run2 = serializeGraph(analyzeRepository(fixture));
    expect(run1).toBe(run2);
  });
});
