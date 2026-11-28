import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { DEFAULT_TIMEZONE, dateToFatSecretDay, formatLocalDate } from './date.js';
import { FatSecretUpstreamError, type FatSecretClient } from './fatsecret.js';
import { parseStrictMeal } from './mappers.js';
import type { ErrorEnvelope, LogFoodResponse } from './types.js';
import { gramsToNumberOfUnits } from './units.js';

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_SEARCH_LIMIT = 8;
const MAX_SEARCH_LIMIT = 50;
const FOOD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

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

export interface ProxyServerOptions {
  client: FatSecretClient;
  timeZone?: string;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
  });
  res.end(payload);
}

function sendError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  upstreamCode?: number
): void {
  const envelope: ErrorEnvelope = {
    error: {
      code,
      message,
      ...(upstreamCode !== undefined ? { upstreamCode } : {}),
    },
  };
  sendJson(res, statusCode, envelope);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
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

function parseRequiredId(value: unknown, fieldName: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  throw new HttpRequestError(400, 'BAD_REQUEST', `"${fieldName}" is required.`);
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

export function createProxyServer(options: ProxyServerOptions): Server {
  const { client, timeZone = DEFAULT_TIMEZONE } = options;

  return createServer(async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Accept',
        });
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      // GET /health
      if (pathname === '/health') {
        if (method !== 'GET') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use GET /health.');
        }
        sendJson(res, 200, { ok: true });
        return;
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

        const diary = await client.getDiary(canonicalDate, epochDay);
        sendJson(res, 200, diary);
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
        sendJson(res, 200, searchResult);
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

        const food = await client.getFood(foodId);
        sendJson(res, 200, food);
        return;
      }

      // POST /log
      if (pathname === '/log') {
        if (method !== 'POST') {
          throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Use POST /log.');
        }

        const body = await readJsonBody(req);

        const foodId = parseRequiredId(body.food_id ?? body.foodId, 'food_id');
        const servingId = parseRequiredId(body.serving_id ?? body.servingId, 'serving_id');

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
        const rawUnits = body.number_of_units ?? body.numberOfUnits;
        const hasUnits = rawUnits !== undefined && rawUnits !== null;

        if (!hasGrams && !hasUnits) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            'Provide either "grams" (recommended) or "number_of_units".'
          );
        }
        if (hasGrams && hasUnits) {
          throw new HttpRequestError(
            400,
            'BAD_REQUEST',
            'Provide either "grams" or "number_of_units", not both.'
          );
        }

        const requestedGrams = hasGrams ? parsePositiveFiniteNumber(body.grams, 'grams') : null;
        const requestedUnits = hasUnits
          ? parsePositiveFiniteNumber(rawUnits, 'number_of_units')
          : null;

        // Always fetch authoritative food & serving metadata from FatSecret; never trust the client blindly.
        const food = await client.getFood(foodId);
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
            throw new HttpRequestError(
              400,
              'UNCONVERTIBLE_SERVING',
              err instanceof Error ? err.message : 'Unable to convert grams for this serving.'
            );
          }
        } else {
          numberOfUnits = requestedUnits!;
        }

        const customEntryName = body.food_entry_name ?? body.entryName;
        const foodEntryName =
          typeof customEntryName === 'string' && customEntryName.trim().length > 0
            ? customEntryName.trim()
            : food.name;

        const foodEntryId = await client.createFoodEntry({
          foodId,
          foodEntryName,
          servingId,
          numberOfUnits,
          meal: parsedMeal.upstream,
          epochDay,
        });

        const payload: LogFoodResponse = {
          food_entry_id: foodEntryId,
          food_id: foodId,
          serving_id: servingId,
          number_of_units: numberOfUnits,
          meal: parsedMeal.display,
          date: canonicalDate,
          epochDay,
        };
        sendJson(res, 201, payload);
        return;
      }

      sendError(res, 404, 'NOT_FOUND', `Route ${method} ${pathname} not found.`);
    } catch (err: unknown) {
      if (err instanceof HttpRequestError) {
        sendError(res, err.statusCode, err.code, err.message);
        return;
      }
      if (err instanceof FatSecretUpstreamError) {
        sendError(res, err.statusCode, 'UPSTREAM_ERROR', err.message, err.upstreamCode);
        return;
      }
      sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error.');
    }
  });
}
