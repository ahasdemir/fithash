import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_TIMEZONE } from './date.js';
import type { ProxyConfig } from './types.js';

export const DEFAULT_FATSECRET_API_URL = 'https://platform.fatsecret.com/rest/server.api';
export const DEFAULT_PORT = 8787;
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_TIMEOUT_MS = 10_000;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * Minimal zero-dependency `.env` loader so `npm run dev` works on Node 20+
 * without extra runtime packages. Existing `process.env` values take precedence.
 */
export function loadDotEnv(filePath = resolve(process.cwd(), '.env')): void {
  if (!existsSync(filePath)) return;

  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    if (!key || process.env[key] !== undefined) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer.`);
  }
  return parsed;
}

export function validateTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(0));
  } catch {
    throw new Error(`Invalid FATSECRET_TIMEZONE "${timeZone}". Expected a valid IANA timezone.`);
  }
  return timeZone;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ProxyConfig {
  const requiredVars = [
    'FATSECRET_CONSUMER_KEY',
    'FATSECRET_CONSUMER_SECRET',
    'FATSECRET_TOKEN',
    'FATSECRET_TOKEN_SECRET',
  ] as const;

  const missing = requiredVars.filter((key) => !env[key] || env[key]!.trim() === '');
  if (missing.length > 0) {
    throw new Error(
      `Missing required FatSecret environment variable(s): ${missing.join(', ')}. ` +
        'Copy .env.example to .env and configure your credentials.'
    );
  }

  const host = env.HOST?.trim() || DEFAULT_HOST;
  const apiKey = env.PROXY_API_KEY?.trim() || undefined;
  const allowInsecurePublicBind = env.ALLOW_UNAUTHENTICATED_PUBLIC_BIND === '1';

  if (!LOOPBACK_HOSTS.has(host) && !apiKey && !allowInsecurePublicBind) {
    throw new Error(
      `Refusing to bind nutrition-proxy on non-loopback host "${host}" without PROXY_API_KEY configured.`
    );
  }

  const timeZone = validateTimeZone(env.FATSECRET_TIMEZONE?.trim() || DEFAULT_TIMEZONE);
  const corsAllowedOrigin = env.CORS_ALLOWED_ORIGIN?.trim() || undefined;
  const idempotencyStorePath = env.IDEMPOTENCY_STORE_PATH?.trim() || undefined;

  return {
    port: parsePositiveInt(env.PORT, DEFAULT_PORT, 'PORT'),
    host,
    apiUrl: env.FATSECRET_API_URL?.trim() || DEFAULT_FATSECRET_API_URL,
    timeZone,
    timeoutMs: parsePositiveInt(env.FATSECRET_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 'FATSECRET_TIMEOUT_MS'),
    apiKey,
    corsAllowedOrigin,
    idempotencyStorePath,
    credentials: {
      consumerKey: env.FATSECRET_CONSUMER_KEY!.trim(),
      consumerSecret: env.FATSECRET_CONSUMER_SECRET!.trim(),
      token: env.FATSECRET_TOKEN!.trim(),
      tokenSecret: env.FATSECRET_TOKEN_SECRET!.trim(),
    },
  };
}
