import path from 'node:path';
import type { GraphEdge } from './ir.js';

export const SKIP_DIRS = new Set([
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
  'bin',
  'obj',
  '.vs',
  '.idea',
]);

export const EXTERNAL_SDKS: Array<{ match: RegExp; id: string; name: string }> = [
  { match: /^stripe(\/|$)/, id: 'l1:external:stripe', name: 'Stripe' },
  { match: /^@aws-sdk\//, id: 'l1:external:aws', name: 'AWS' },
  { match: /^@sentry\//, id: 'l1:external:sentry', name: 'Sentry' },
  { match: /^resend(\/|$)/, id: 'l1:external:resend', name: 'Resend' },
  { match: /^twilio(\/|$)/, id: 'l1:external:twilio', name: 'Twilio' },
  { match: /^openai(\/|$)/, id: 'l1:external:openai', name: 'OpenAI' },
  { match: /^@sendgrid\//, id: 'l1:external:sendgrid', name: 'SendGrid' },
];

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function slugify(value: string, fallback = 'unnamed'): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback
  );
}

export function shortHash(value: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 6);
}

export function slugifyUnique(value: string, fallback = 'unnamed'): string {
  return `${slugify(value, fallback)}-${shortHash(value)}`;
}

export function relPath(repoRoot: string, absPath: string): string {
  return path.relative(repoRoot, absPath).split(path.sep).join('/');
}

export function makeEdge(
  source: string,
  target: string,
  kind: GraphEdge['kind'],
  label?: string,
): GraphEdge {
  const id = `edge:${source}->${target}:${kind}`;
  return label ? { id, source, target, kind, label } : { id, source, target, kind };
}
