import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeRepository, serializeGraph } from '../src/index.js';

function createFixtureRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-fixture-'));

  fs.writeFileSync(
    path.join(dir, 'docker-compose.yml'),
    [
      'services:',
      '  db:',
      '    image: postgres:16',
      '  cache:',
      '    image: redis:7',
      '  api:',
      '    image: node:22',
      '    environment:',
      '      - DATABASE_URL=postgres://localhost/app',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(dir, '.env.example'),
    ['DATABASE_URL=postgres://localhost/app', 'STRIPE_SECRET_KEY=sk_test_xxx', 'PUBLIC_URL=http://localhost:3000'].join(
      '\n',
    ),
    'utf8',
  );

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'demo-shop',
        dependencies: {
          next: '^15.0.0',
          react: '^19.0.0',
          stripe: '^17.0.0',
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  return dir;
}

describe('Strata Slice 0 Analyzer', () => {
  it('extracts L1 and L2 nodes from docker-compose.yml, .env.example, and package.json', () => {
    const fixtureDir = createFixtureRepo();
    try {
      const graph = analyzeRepository(fixtureDir);

      expect(graph.schemaVersion).toBe('1.0.0');
      expect(graph.nodes.some((n) => n.id === graph.rootId && n.abstractionLevel === 'L1')).toBe(true);
      expect(graph.nodes.some((n) => n.kind === 'datastore' && n.name.includes('PostgreSQL'))).toBe(true);
      expect(graph.nodes.some((n) => n.kind === 'datastore' && n.name.includes('Redis'))).toBe(true);
      expect(graph.nodes.some((n) => n.kind === 'external_service' && n.name === 'Stripe')).toBe(true);
      expect(graph.nodes.some((n) => n.kind === 'actor' && n.name === 'Browser / Client')).toBe(true);

      const envSeam = graph.nodes.find((n) => n.id === 'l2:seam:env-config');
      expect(envSeam).toBeDefined();
      expect(envSeam?.contract.envVars).toEqual(['DATABASE_URL', 'PUBLIC_URL', 'STRIPE_SECRET_KEY']);

      const pkgNode = graph.nodes.find((n) => n.kind === 'container' && n.name === 'demo-shop');
      expect(pkgNode).toBeDefined();
      expect(pkgNode?.parentId).toBe(graph.rootId);
      expect(pkgNode?.sideEffects.callsExternal).toContain('Stripe');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  it('produces byte-for-byte identical strata.graph.json across repeated runs', () => {
    const fixtureDir = createFixtureRepo();
    try {
      const run1 = serializeGraph(analyzeRepository(fixtureDir));
      const run2 = serializeGraph(analyzeRepository(fixtureDir));
      expect(run1).toBe(run2);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});
