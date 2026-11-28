import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { DEFAULT_TIMEZONE, dateToFatSecretDay, formatLocalDate } from './date.js';
import { FatSecretUpstreamError, type FatSecretClient } from './fatsecret.js';
import { parseStrictMeal } from './mappers.js';
import type {
  DeleteFoodEntryResponse,
  ErrorEnvelope,
  FoodDetailResponse,
  LogFoodResponse,
} from './types.js';
import {
  MAX_GRAMS,
  MAX_UNITS,
  MIN_GRAMS,
  MIN_UNITS,
  gramsToNumberOfUnits,
  isGramBasedServing,
  mlToNumberOfUnits,
  roundUnits,
} from './units.js';

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_SEARCH_LIMIT = 8;
const MAX_SEARCH_LIMIT = 50;
const FOOD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{16,64}$/;
const MAX_ENTRY_NAME_LENGTH = 150;
const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FOOD_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_FOOD_CACHE_ENTRIES = 500;

class HttpRequestError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'HttpRequestError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface IdempotencyRecord {
  state: 'in_flight' | 'committed';
  requestHash: string;
  createdAt: number;
  response?: LogFoodResponse;
}

interface CachedFood {
  value: FoodDetailResponse;
  expiresAt: number;
}

export interface ProxyServerOptions {
  client: FatSecretClient;
  timeZone?: string;
  /** When configured, every route except GET /health requires Authorization: Bearer <apiKey>. */
  apiKey?: string;
  /** Optional single allowed CORS origin; omitted by default (no wildcard '*'). */
  corsAllowedOrigin?: string;
  /** Optional path to persist idempotency records across restarts. */
  idempotencyStorePath?: string;
  idempotencyTtlMs?: number;
  foodCacheTtlMs?: number;
  /** Optional redactor for internal 500 error logs. */
  redactLog?: (message: string) => string;
}

function constantTimeBearerMatch(authHeader: string | undefined, expectedKey: string): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(expectedKey, 'utf8');
  if (provided.length !== expected.length) {
    // Run a dummy compare to avoid short-circuit timing signal on matching length checks.
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(provided, expected);
}

function buildCorsHeaders(corsAllowedOrigin?: string): Record<string, string> {
  if (!corsAllowedOrigin) return {};
  return {
    'Access-Control-Allow-Origin': corsAllowedOrigin,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Idempotency-Key',
  };
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  corsAllowedOrigin?: string,
  extraHeaders?: Record<string, string>
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...buildCorsHeaders(corsAllowedOrigin),
    ...(extraHeaders ?? {}),
  });
  res.end(payload);
}

function sendError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  corsAllowedOrigin?: string,
  upstreamCode?: number
): void {
  const envelope: ErrorEnvelope = {
    error: {
      code,
      message,
      ...(upstreamCode !== undefined ? { upstreamCode } : {}),
    },
  };
  sendJson(res, statusCode, envelope, corsAllowedOrigin);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader) {
    const declared = Number(Array.isArray(contentLengthHeader) ? contentLengthHeader[0] : contentLengthHeader);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      req.destroy();
      throw new HttpRequestError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 64 KB limit.');
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      req.destroy();
      throw new HttpRequestError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 64 KB limit.');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    throw new HttpRequestError(400, 'BAD_REQUEST', 'Request body must be a JSON object.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpRequestError(400, 'BAD_REQUEST', 'Request body is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpRequestError(400, 'BAD_REQUEST', 'Request body must be a JSON object.');
  }

  return parsed as Record<string, unknown>;
}

function parsePositiveFiniteNumber(value: unknown, fieldName: string): number {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num) || num <= 0) {
    throw new HttpRequestError(
      400,
      'BAD_REQUEST',
      `"${fieldName}" must be a positive finite number.`
    );
  }
  return num;
}

function parseRequiredSafeId(value: unknown, fieldName: string): string {
  let id: string;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    id = String(value);
  } else if (typeof value === 'string' && value.trim().length > 0) {
    id = value.trim();
  } else {
    throw new HttpRequestError(400, 'BAD_REQUEST', `"${fieldName}" is required.`);
  }

  if (!FOOD_ID_RE.test(id)) {
    throw new HttpRequestError(400, 'BAD_REQUEST', `"${fieldName}" has an invalid format.`);
  }
  return id;
}

function sanitizeEntryName(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ENTRY_NAME_LENGTH);
}

function parseLimit(url: URL): number {
  const raw = url.searchParams.get('limit') ?? url.searchParams.get('maxResults');
  if (raw === null || raw.trim() === '') {
    return DEFAULT_SEARCH_LIMIT;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_SEARCH_LIMIT) {
    throw new HttpRequestError(
      400,
      'BAD_REQUEST',
      `"limit" must be an integer between 1 and ${MAX_SEARCH_LIMIT}.`
    );
  }
  return parsed;
}

function computeRequestHash(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function loadIdempotencyStore(storePath?: string): Map<string, IdempotencyRecord> {
  const map = new Map<string, IdempotencyRecord>();
  if (!storePath || !existsSync(storePath)) return map;
  try {
    const raw = JSON.parse(readFileSync(storePath, 'utf8')) as Record<string, IdempotencyRecord>;
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v === 'object' && typeof v.requestHash === 'string') {
          map.set(k, v);
        }
      }
    }
  } catch {
    // Start clean if persisted file is unreadable.
  }
  return map;
}

function persistIdempotencyStore(
  store: Map<string, IdempotencyRecord>,
  storePath?: string
): void {
  if (!storePath) return;
  try {
    const obj: Record<string, IdempotencyRecord> = {};
    for (const [k, v] of store.entries()) {
      obj[k] = v;
    }
    const tmpPath = `${storePath}.tmp.${process.pid}`;
    writeFileSync(tmpPath, JSON.stringify(obj), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, storePath);
  } catch {
    // Non-fatal; in-memory store still protects the running process.
  }
}

export function createProxyServer(options: ProxyServerOptions): Server {
  const {
    client,
    timeZone = DEFAULT_TIMEZONE,
    apiKey,
    corsAllowedOrigin,
    idempotencyStorePath,
    idempotencyTtlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
    foodCacheTtlMs = DEFAULT_FOOD_CACHE_TTL_MS,
    redactLog,
  } = options;

  const idempotencyStore = loadIdempotencyStore(idempotencyStorePath);
  const foodCache = new Map<string, CachedFood>();

  function pruneIdempotencyStore(now: number): void {
    let changed = false;
    for (const [key, rec] of idempotencyStore.entries()) {
      if (now - rec.createdAt > idempotencyTtlMs) {
        idempotencyStore.delete(key);
        changed = true;
      }
    }
    if (changed) {
      persistIdempotencyStore(idempotencyStore, idempotencyStorePath);
    }
  }

  async function getFoodCached(foodId: string): Promise<FoodDetailResponse> {
    const now = Date.now();
    const cached = foodCache.get(foodId);
    if (cached && cached.expiresAt > now) {
      // Refresh LRU ordering.
      foodCache.delete(foodId);
      foodCache.set(foodId, cached);
      return cached.value;
    }

    const food = await client.getFood(foodId);
    if (foodCacheTtlMs > 0) {
      if (foodCache.size >= MAX_FOOD_CACHE_ENTRIES) {
        const oldestKey = foodCache.keys().next().value;
        if (oldestKey !== undefined) {
          foodCache.delete(oldestKey);
        }
      }
      foodCache.set(foodId, { value: food, expiresAt: now + foodCacheTtlMs });
    }
    return food;
  }

  return createServer(async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      if (method === 'OPTIONS') {
        res.writeHead(204, buildCorsHeaders(corsAllowedOrigin));
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      // GET /health (always unauthenticated)
      if (pathname === '/health') {
        if (method !== 'GET') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use GET /health.');
        }
        sendJson(res, 200, { ok: true }, corsAllowedOrigin);
        return;
      }

      // Enforce Bearer auth on all other routes when PROXY_API_KEY is configured.
      if (apiKey) {
        const rawAuth = Array.isArray(req.headers.authorization)
          ? req.headers.authorization[0]
          : req.headers.authorization;
        if (!constantTimeBearerMatch(rawAuth, apiKey)) {
          throw new HttpRequestError(401, 'UNAUTHORIZED', 'Missing or invalid proxy API key.');
        }
      }

      // GET /diary?date=YYYY-MM-DD
      if (pathname === '/diary') {
        if (method !== 'GET') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use GET /diary.');
        }
        const dateParam = url.searchParams.get('date');
        if (!dateParam || !dateParam.trim()) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            'Query parameter "date" (YYYY-MM-DD) is required.'
          );
        }

        let canonicalDate: string;
        let epochDay: number;
        try {
          canonicalDate = formatLocalDate(dateParam, timeZone);
          epochDay = dateToFatSecretDay(canonicalDate, timeZone);
        } catch (err: unknown) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            err instanceof Error ? err.message : 'Invalid date parameter.'
          );
        }
        if (epochDay < 0) {
          throw new HttpRequestError(400, 'BAD_REQUEST', 'Date must be on or after 1970-01-01.');
        }

        const diary = await client.getDiary(canonicalDate, epochDay);
        sendJson(res, 200, diary, corsAllowedOrigin);
        return;
      }

      // DELETE or PATCH /diary/:entryId
      if (pathname.startsWith('/diary/')) {
        if (method !== 'DELETE' && method !== 'PATCH') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use DELETE or PATCH /diary/:entryId.');
        }
        const rawId = pathname.slice('/diary/'.length);
        let entryId: string;
        try {
          entryId = decodeURIComponent(rawId).trim();
        } catch {
          throw new HttpRequestError(400, 'BAD_REQUEST', 'Malformed food entry ID.');
        }
        if (!entryId || !FOOD_ID_RE.test(entryId)) {
          throw new HttpRequestError(400, 'BAD_REQUEST', 'Invalid food entry ID.');
        }

        if (method === 'DELETE') {
          await client.deleteFoodEntry(entryId);
          const payload: DeleteFoodEntryResponse = {
            deleted: true,
            food_entry_id: entryId,
          };
          sendJson(res, 200, payload, corsAllowedOrigin);
          return;
        }

        // PATCH /diary/:entryId -> food_entry.edit
        if (!client.editFoodEntry) {
          throw new HttpRequestError(501, 'NOT_IMPLEMENTED', 'food_entry.edit is not enabled on this client.');
        }
        const body = await readJsonBody(req);
        const foodId = parseRequiredSafeId(body.food_id ?? body.foodId, 'food_id');
        const servingId = parseRequiredSafeId(body.serving_id ?? body.servingId, 'serving_id');

        let canonicalDate = formatLocalDate(new Date(), timeZone);
        let epochDay = dateToFatSecretDay(canonicalDate, timeZone);
        if (typeof body.date === 'string' && body.date.trim()) {
          try {
            canonicalDate = formatLocalDate(body.date, timeZone);
            epochDay = dateToFatSecretDay(canonicalDate, timeZone);
          } catch (err: unknown) {
            throw new HttpRequestError(
              400,
              'BAD_REQUEST',
              err instanceof Error ? err.message : 'Invalid date.'
            );
          }
        }

        let parsedMeal: ReturnType<typeof parseStrictMeal>;
        try {
          parsedMeal = parseStrictMeal(body.meal);
        } catch (err: unknown) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            err instanceof Error ? err.message : 'Invalid meal.'
          );
        }

        const hasGrams = body.grams !== undefined && body.grams !== null;
        const hasMl = body.ml !== undefined && body.ml !== null;
        const rawUnits = body.number_of_units ?? body.numberOfUnits;
        const hasUnits = rawUnits !== undefined && rawUnits !== null;
        const modeCount = Number(hasGrams) + Number(hasMl) + Number(hasUnits);
        if (modeCount !== 1) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            'Provide exactly one of "grams", "ml", or "number_of_units".'
          );
        }

        const requestedGrams = hasGrams ? parsePositiveFiniteNumber(body.grams, 'grams') : null;
        const requestedMl = hasMl ? parsePositiveFiniteNumber(body.ml, 'ml') : null;
        const requestedUnits = hasUnits ? parsePositiveFiniteNumber(rawUnits, 'number_of_units') : null;

        const food = await getFoodCached(foodId);
        const serving = food.servings.find((item) => item.serving_id === servingId);
        if (!serving) {
          throw new HttpRequestError(
            400,
            'INVALID_SERVING',
            `Serving "${servingId}" was not found for food "${foodId}".`
          );
        }

        let numberOfUnits: number;
        if (requestedGrams !== null) {
          try {
            numberOfUnits = gramsToNumberOfUnits(requestedGrams, serving);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Unable to convert grams.';
            throw new HttpRequestError(400, err instanceof RangeError && msg.includes('UNIT_UNDERFLOW') ? 'UNIT_UNDERFLOW' : 'UNCONVERTIBLE_SERVING', msg);
          }
        } else if (requestedMl !== null) {
          try {
            numberOfUnits = mlToNumberOfUnits(requestedMl, serving);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Unable to convert ml.';
            throw new HttpRequestError(400, err instanceof RangeError && msg.includes('UNIT_UNDERFLOW') ? 'UNIT_UNDERFLOW' : 'UNCONVERTIBLE_SERVING', msg);
          }
        } else {
          if (isGramBasedServing(serving)) {
            throw new HttpRequestError(400, 'USE_GRAMS_FOR_GRAM_SERVING', 'Use "grams" for gram-based servings.');
          }
          try {
            numberOfUnits = roundUnits(requestedUnits!);
          } catch (err: unknown) {
            throw new HttpRequestError(400, 'UNIT_UNDERFLOW', err instanceof Error ? err.message : 'number_of_units underflow.');
          }
        }

        const customEntryName = body.food_entry_name ?? body.entryName;
        const sanitizedCustom =
          typeof customEntryName === 'string' ? sanitizeEntryName(customEntryName) : '';
        const foodEntryName = sanitizedCustom || sanitizeEntryName(food.name) || 'Food';

        await client.editFoodEntry({
          entryId,
          foodEntryName,
          servingId,
          numberOfUnits,
          meal: parsedMeal.upstream,
        });

        const editPayload: LogFoodResponse = {
          food_entry_id: entryId,
          food_id: foodId,
          serving_id: servingId,
          number_of_units: numberOfUnits,
          meal: parsedMeal.display,
          date: canonicalDate,
          epochDay,
        };
        sendJson(res, 200, editPayload, corsAllowedOrigin);
        return;
      }

      // GET /search?q=...&limit=8
      if (pathname === '/search') {
        if (method !== 'GET') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use GET /search.');
        }
        const q = (url.searchParams.get('q') ?? '').trim();
        if (!q) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            'Query parameter "q" must be a non-empty string.'
          );
        }
        const limit = parseLimit(url);
        const searchResult = await client.searchFoods(q, limit);
        sendJson(res, 200, searchResult, corsAllowedOrigin);
        return;
      }

      // GET /food/:id
      if (pathname.startsWith('/food/')) {
        if (method !== 'GET') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use GET /food/:id.');
        }
        const rawId = pathname.slice('/food/'.length);
        let foodId: string;
        try {
          foodId = decodeURIComponent(rawId).trim();
        } catch {
          throw new HttpRequestError(400, 'BAD_REQUEST', 'Malformed food ID.');
        }
        if (!foodId || !FOOD_ID_RE.test(foodId)) {
          throw new HttpRequestError(400, 'BAD_REQUEST', 'Invalid food ID.');
        }

        const food = await getFoodCached(foodId);
        sendJson(res, 200, food, corsAllowedOrigin);
        return;
      }

      // POST /log
      if (pathname === '/log') {
        if (method !== 'POST') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use POST /log.');
        }

        const rawIdemHeader = req.headers['idempotency-key'];
        const idempotencyKey =
          typeof rawIdemHeader === 'string'
            ? rawIdemHeader.trim()
            : Array.isArray(rawIdemHeader) && rawIdemHeader[0]
              ? rawIdemHeader[0].trim()
              : undefined;

        if (idempotencyKey !== undefined && idempotencyKey.length > 0) {
          if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
            throw new HttpRequestError(
              400,
              'INVALID_IDEMPOTENCY_KEY',
              'Idempotency-Key must be 16-64 characters matching [A-Za-z0-9._:-].'
            );
          }
        }

        const body = await readJsonBody(req);

        const foodId = parseRequiredSafeId(body.food_id ?? body.foodId, 'food_id');
        const servingId = parseRequiredSafeId(body.serving_id ?? body.servingId, 'serving_id');

        if (typeof body.date !== 'string' || !body.date.trim()) {
          throw new HttpRequestError(400, 'BAD_REQUEST', '"date" (YYYY-MM-DD) is required.');
        }

        let canonicalDate: string;
        let epochDay: number;
        try {
          canonicalDate = formatLocalDate(body.date, timeZone);
          epochDay = dateToFatSecretDay(canonicalDate, timeZone);
        } catch (err: unknown) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            err instanceof Error ? err.message : 'Invalid date.'
          );
        }
        if (epochDay < 0) {
          throw new HttpRequestError(400, 'BAD_REQUEST', 'Date must be on or after 1970-01-01.');
        }

        let parsedMeal: ReturnType<typeof parseStrictMeal>;
        try {
          parsedMeal = parseStrictMeal(body.meal);
        } catch (err: unknown) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            err instanceof Error ? err.message : 'Invalid meal.'
          );
        }

        const hasGrams = body.grams !== undefined && body.grams !== null;
        const hasMl = body.ml !== undefined && body.ml !== null;
        const rawUnits = body.number_of_units ?? body.numberOfUnits;
        const hasUnits = rawUnits !== undefined && rawUnits !== null;
        const modeCount = Number(hasGrams) + Number(hasMl) + Number(hasUnits);

        if (modeCount === 0) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            'Provide either "grams" (recommended), "ml", or "number_of_units".'
          );
        }
        if (modeCount > 1) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            'Provide only one of "grams", "ml", or "number_of_units".'
          );
        }

        const requestedGrams = hasGrams ? parsePositiveFiniteNumber(body.grams, 'grams') : null;
        const requestedMl = hasMl ? parsePositiveFiniteNumber(body.ml, 'ml') : null;
        const requestedUnits = hasUnits
          ? parsePositiveFiniteNumber(rawUnits, 'number_of_units')
          : null;

        if (requestedGrams !== null && (requestedGrams < MIN_GRAMS || requestedGrams > MAX_GRAMS)) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            `"grams" must be between ${MIN_GRAMS} and ${MAX_GRAMS}.`
          );
        }
        if (requestedMl !== null && (requestedMl < MIN_GRAMS || requestedMl > MAX_GRAMS)) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            `"ml" must be between ${MIN_GRAMS} and ${MAX_GRAMS}.`
          );
        }
        if (requestedUnits !== null && (requestedUnits < MIN_UNITS || requestedUnits > MAX_UNITS)) {
          throw new HttpRequestError(
            400,
            requestedUnits < MIN_UNITS ? 'UNIT_UNDERFLOW' : 'BAD_REQUEST',
            `"number_of_units" must be between ${MIN_UNITS} and ${MAX_UNITS}.`
          );
        }

        // Always verify serving metadata from FatSecret (cached 5m); never trust the client blindly.
        const food = await getFoodCached(foodId);
        const serving = food.servings.find((item) => item.serving_id === servingId);
        if (!serving) {
          throw new HttpRequestError(
            400,
            'INVALID_SERVING',
            `Serving "${servingId}" was not found for food "${foodId}".`
          );
        }

        let numberOfUnits: number;
        if (requestedGrams !== null) {
          try {
            numberOfUnits = gramsToNumberOfUnits(requestedGrams, serving);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Unable to convert grams for this serving.';
            if (err instanceof RangeError && msg.includes('UNIT_UNDERFLOW')) {
              throw new HttpRequestError(400, 'UNIT_UNDERFLOW', msg);
            }
            throw new HttpRequestError(400, 'UNCONVERTIBLE_SERVING', msg);
          }
        } else if (requestedMl !== null) {
          try {
            numberOfUnits = mlToNumberOfUnits(requestedMl, serving);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Unable to convert ml for this serving.';
            if (err instanceof RangeError && msg.includes('UNIT_UNDERFLOW')) {
              throw new HttpRequestError(400, 'UNIT_UNDERFLOW', msg);
            }
            throw new HttpRequestError(400, 'UNCONVERTIBLE_SERVING', msg);
          }
        } else {
          // Guard F-03: never allow raw number_of_units on gram-based servings (prevents 100x under-log).
          if (isGramBasedServing(serving)) {
            throw new HttpRequestError(
              400,
              'USE_GRAMS_FOR_GRAM_SERVING',
              'Use "grams" instead of raw "number_of_units" for gram-based servings.'
            );
          }
          try {
            numberOfUnits = roundUnits(requestedUnits!);
          } catch (err: unknown) {
            throw new HttpRequestError(
              400,
              'UNIT_UNDERFLOW',
              err instanceof Error ? err.message : 'number_of_units underflow.'
            );
          }
        }

        if (numberOfUnits < MIN_UNITS || numberOfUnits > MAX_UNITS) {
          throw new HttpRequestError(
            400,
            numberOfUnits < MIN_UNITS ? 'UNIT_UNDERFLOW' : 'BAD_REQUEST',
            `Converted number_of_units (${numberOfUnits}) is outside [${MIN_UNITS}, ${MAX_UNITS}].`
          );
        }

        const customEntryName = body.food_entry_name ?? body.entryName;
        const sanitizedCustom =
          typeof customEntryName === 'string' ? sanitizeEntryName(customEntryName) : '';
        const foodEntryName = sanitizedCustom || sanitizeEntryName(food.name) || 'Food';

        // Idempotency check & replay
        const activeIdemKey = idempotencyKey && idempotencyKey.length > 0 ? idempotencyKey : null;
        const requestHash = activeIdemKey
          ? computeRequestHash({
              foodId,
              servingId,
              date: canonicalDate,
              meal: parsedMeal.display,
              numberOfUnits,
              foodEntryName,
            })
          : null;

        if (activeIdemKey && requestHash) {
          const now = Date.now();
          pruneIdempotencyStore(now);
          const existing = idempotencyStore.get(activeIdemKey);
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new HttpRequestError(
                409,
                'IDEMPOTENCY_CONFLICT',
                'Idempotency-Key was already used with a different request payload.'
              );
            }
            if (existing.state === 'committed' && existing.response) {
              sendJson(res, 201, existing.response, corsAllowedOrigin, {
                'Idempotency-Replayed': 'true',
              });
              return;
            }
            // Prior attempt was left in_flight (e.g. timeout): reconcile against live diary first.
            try {
              const liveDiary = await client.getDiary(canonicalDate, epochDay);
              const matched = liveDiary.entries.find(
                (entry) =>
                  entry.food_id === foodId &&
                  entry.meal === parsedMeal.display &&
                  (entry.serving_id === null || entry.serving_id === servingId) &&
                  Math.abs(entry.number_of_units - numberOfUnits) <=
                    Math.max(0.001, numberOfUnits * 0.05)
              );
              if (matched) {
                const recovered: LogFoodResponse = {
                  food_entry_id: matched.food_entry_id,
                  food_id: foodId,
                  serving_id: servingId,
                  number_of_units: numberOfUnits,
                  meal: parsedMeal.display,
                  date: canonicalDate,
                  epochDay,
                };
                idempotencyStore.set(activeIdemKey, {
                  state: 'committed',
                  requestHash,
                  createdAt: existing.createdAt,
                  response: recovered,
                });
                persistIdempotencyStore(idempotencyStore, idempotencyStorePath);
                sendJson(res, 201, recovered, corsAllowedOrigin, {
                  'Idempotency-Replayed': 'true',
                });
                return;
              }
            } catch {
              // Fall through to 409 WRITE_UNCERTAIN if reconciliation diary read fails.
            }
            throw new HttpRequestError(
              409,
              'WRITE_UNCERTAIN',
              'A previous write with this Idempotency-Key is still in flight or uncertain; check GET /diary before retrying.'
            );
          }

          idempotencyStore.set(activeIdemKey, {
            state: 'in_flight',
            requestHash,
            createdAt: now,
          });
          persistIdempotencyStore(idempotencyStore, idempotencyStorePath);
        }

        let foodEntryId: string;
        try {
          foodEntryId = await client.createFoodEntry({
            foodId,
            foodEntryName,
            servingId,
            numberOfUnits,
            meal: parsedMeal.upstream,
            epochDay,
          });
        } catch (err: unknown) {
          // Clear in_flight only on deterministic client-side / 4xx failures;
          // preserve in_flight on 5xx / timeout so retries reconcile via GET /diary.
          if (
            activeIdemKey &&
            err instanceof FatSecretUpstreamError &&
            err.statusCode >= 400 &&
            err.statusCode < 500
          ) {
            idempotencyStore.delete(activeIdemKey);
            persistIdempotencyStore(idempotencyStore, idempotencyStorePath);
          }
          throw err;
        }

        const payload: LogFoodResponse = {
          food_entry_id: foodEntryId,
          food_id: foodId,
          serving_id: servingId,
          number_of_units: numberOfUnits,
          meal: parsedMeal.display,
          date: canonicalDate,
          epochDay,
        };

        if (activeIdemKey && requestHash) {
          idempotencyStore.set(activeIdemKey, {
            state: 'committed',
            requestHash,
            createdAt: Date.now(),
            response: payload,
          });
          persistIdempotencyStore(idempotencyStore, idempotencyStorePath);
        }

        sendJson(res, 201, payload, corsAllowedOrigin);
        return;
      }

      sendError(res, 404, 'NOT_FOUND', `Route ${method} ${pathname} not found.`, corsAllowedOrigin);
    } catch (err: unknown) {
      if (err instanceof HttpRequestError) {
        sendError(res, err.statusCode, err.code, err.message, corsAllowedOrigin);
        return;
      }
      if (err instanceof FatSecretUpstreamError) {
        sendError(
          res,
          err.statusCode,
          err.errorCode,
          err.message,
          corsAllowedOrigin,
          err.upstreamCode
        );
        return;
      }
      const rawMsg = err instanceof Error ? err.stack || err.message : String(err);
      const safeLog = redactLog ? redactLog(rawMsg) : rawMsg;
      console.error(`[nutrition-proxy] unexpected error: ${safeLog}`);
      sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error.', corsAllowedOrigin);
    }
  });
}
