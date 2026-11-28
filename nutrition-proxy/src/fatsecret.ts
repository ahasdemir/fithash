import {
  SilentEmptyDiaryError,
  mapDiaryResponse,
  mapFoodDetailResponse,
  mapFoodEntryCreateResponse,
  mapFoodEntryDeleteResponse,
  mapSearchResponse,
} from './mappers.js';
import { percentEncode, signOAuth1Request } from './oauth1.js';
import type {
  DiaryResponse,
  FatSecretCredentials,
  FatSecretErrorPayload,
  FatSecretMeal,
  FoodDetailResponse,
  RawFatSecretDiaryResponse,
  RawFatSecretFoodEntryCreateResponse,
  RawFatSecretFoodEntryDeleteResponse,
  RawFatSecretFoodResponse,
  RawFatSecretSearchResponse,
  SearchResponse,
} from './types.js';
import { formatUnitsForFatSecret } from './units.js';

const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_UPSTREAM_RESPONSE_BYTES = 1024 * 1024; // 1 MB

const AUTH_ERROR_CODES = new Set([2, 5, 7, 8, 9, 13, 14, 21]);
const VALIDATION_ERROR_CODES = new Set([101, 102, 107, 108]);

export class FatSecretUpstreamError extends Error {
  public readonly statusCode: number;
  public readonly errorCode: string;
  public readonly upstreamCode?: number;

  constructor(
    message: string,
    statusCode = 502,
    upstreamCode?: number,
    errorCode = 'UPSTREAM_ERROR'
  ) {
    super(message);
    this.name = 'FatSecretUpstreamError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.upstreamCode = upstreamCode;
  }
}

export interface EditFoodEntryInput {
  entryId: string;
  foodEntryName: string;
  servingId: string;
  numberOfUnits: number;
  meal: FatSecretMeal;
}

export interface CreateFoodEntryInput {
  foodId: string;
  foodEntryName: string;
  servingId: string;
  numberOfUnits: number;
  meal: FatSecretMeal;
  epochDay: number;
}

export interface FatSecretClient {
  getDiary(date: string, epochDay: number): Promise<DiaryResponse>;
  searchFoods(query: string, limit: number): Promise<SearchResponse>;
  getFood(foodId: string): Promise<FoodDetailResponse>;
  createFoodEntry(input: CreateFoodEntryInput): Promise<string>;
  deleteFoodEntry(entryId: string): Promise<void>;
  editFoodEntry?(input: EditFoodEntryInput): Promise<void>;
}

export interface FatSecretClientOptions {
  apiUrl: string;
  credentials: FatSecretCredentials;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/**
 * Redacts all FatSecret credentials (raw and RFC 3986 percent-encoded forms)
 * from any string before surfacing it in an error response or log line.
 */
export function redactSecrets(text: string, credentials: FatSecretCredentials): string {
  const candidates = [
    credentials.consumerSecret,
    credentials.tokenSecret,
    credentials.consumerKey,
    credentials.token,
  ]
    .filter((value) => value.length > 0)
    .flatMap((value) => [value, percentEncode(value)]);

  // Longest first so partial substrings do not prevent full redaction.
  const unique = [...new Set(candidates)].sort((a, b) => b.length - a.length);

  let sanitized = text;
  for (const secret of unique) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  return sanitized;
}

function encodeFormParams(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${percentEncode(k)}=${percentEncode(v)}`)
    .join('&');
}

function classifyFatSecretError(
  upstreamCode?: number,
  httpStatus?: number
): { statusCode: number; errorCode: string } {
  if (
    (upstreamCode !== undefined && AUTH_ERROR_CODES.has(upstreamCode)) ||
    httpStatus === 401 ||
    httpStatus === 403
  ) {
    return { statusCode: 401, errorCode: 'UPSTREAM_AUTH_ERROR' };
  }
  if (upstreamCode === 12 || httpStatus === 429) {
    return { statusCode: 429, errorCode: 'RATE_LIMITED' };
  }
  if (upstreamCode === 106 || httpStatus === 404) {
    return { statusCode: 404, errorCode: 'UPSTREAM_NOT_FOUND' };
  }
  if (
    (upstreamCode !== undefined && VALIDATION_ERROR_CODES.has(upstreamCode)) ||
    httpStatus === 400
  ) {
    return { statusCode: 400, errorCode: 'UPSTREAM_VALIDATION_ERROR' };
  }
  return { statusCode: 502, errorCode: 'UPSTREAM_ERROR' };
}

function parseUpstreamError(
  payload: unknown,
  credentials: FatSecretCredentials,
  httpStatus?: number
): FatSecretUpstreamError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) {
    return null;
  }

  const errObj = (payload as FatSecretErrorPayload).error;
  if (!errObj || typeof errObj !== 'object') {
    return null;
  }

  const rawCode = errObj.code !== undefined ? Number(errObj.code) : undefined;
  const upstreamCode = rawCode !== undefined && Number.isFinite(rawCode) ? rawCode : undefined;
  const rawMessage =
    typeof errObj.message === 'string' && errObj.message.trim()
      ? errObj.message.trim()
      : 'Unknown FatSecret API error';

  const safeMessage = redactSecrets(rawMessage, credentials);
  const formatted =
    upstreamCode !== undefined
      ? `FatSecret error (${upstreamCode}): ${safeMessage}`
      : `FatSecret error: ${safeMessage}`;

  const { statusCode, errorCode } = classifyFatSecretError(upstreamCode, httpStatus);
  return new FatSecretUpstreamError(formatted, statusCode, upstreamCode, errorCode);
}

async function readResponseTextBounded(response: Response): Promise<string> {
  const contentLength = response.headers?.get('content-length');
  if (contentLength) {
    const parsedLen = Number(contentLength);
    if (Number.isFinite(parsedLen) && parsedLen > MAX_UPSTREAM_RESPONSE_BYTES) {
      throw new FatSecretUpstreamError('FatSecret response exceeded maximum allowed size.', 502);
    }
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_UPSTREAM_RESPONSE_BYTES) {
    throw new FatSecretUpstreamError('FatSecret response exceeded maximum allowed size.', 502);
  }
  return text;
}

export function createFatSecretClient(options: FatSecretClientOptions): FatSecretClient {
  const apiUrl = options.apiUrl;
  const credentials = options.credentials;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  async function callFatSecret<T>(
    httpMethod: 'GET' | 'POST',
    methodName: string,
    extraParams: Record<string, string>
  ): Promise<T> {
    const params: Record<string, string> = {
      method: methodName,
      format: 'json',
      ...extraParams,
    };

    const signed = signOAuth1Request({
      method: httpMethod,
      url: apiUrl,
      params,
      consumerKey: credentials.consumerKey,
      consumerSecret: credentials.consumerSecret,
      token: credentials.token,
      tokenSecret: credentials.tokenSecret,
    });

    const encodedParams = encodeFormParams(params);
    const requestUrl =
      httpMethod === 'GET'
        ? `${apiUrl}${apiUrl.includes('?') ? '&' : '?'}${encodedParams}`
        : apiUrl;

    const headers: Record<string, string> = {
      Authorization: signed.authorizationHeader,
      Accept: 'application/json',
    };
    if (httpMethod === 'POST') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }

    const controller = new AbortController();
    const timer =
      timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined;

    let response: Response;
    let responseText: string;
    try {
      response = await fetchFn(requestUrl, {
        method: httpMethod,
        headers,
        body: httpMethod === 'POST' ? encodedParams : undefined,
        signal: controller.signal,
      });
      // Keep the timeout active while reading the body so stalled streams abort cleanly.
      responseText = await readResponseTextBounded(response);
    } catch (err: unknown) {
      if (err instanceof FatSecretUpstreamError) {
        throw err;
      }
      const isAbort =
        err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
      if (isAbort) {
        throw new FatSecretUpstreamError(
          'FatSecret API request timed out.',
          504,
          undefined,
          'UPSTREAM_TIMEOUT'
        );
      }
      const rawMsg = err instanceof Error ? err.message : 'Network error calling FatSecret API';
      throw new FatSecretUpstreamError(
        `FatSecret network error: ${redactSecrets(rawMsg, credentials)}`,
        502,
        undefined,
        'UPSTREAM_ERROR'
      );
    } finally {
      if (timer) clearTimeout(timer);
    }

    let parsed: unknown = null;
    if (responseText.trim().length > 0) {
      try {
        parsed = JSON.parse(responseText);
      } catch {
        if (!response.ok) {
          const { statusCode, errorCode } = classifyFatSecretError(undefined, response.status);
          throw new FatSecretUpstreamError(
            `FatSecret returned HTTP ${response.status}: ${redactSecrets(responseText.slice(0, 200), credentials)}`,
            statusCode,
            undefined,
            errorCode
          );
        }
        throw new FatSecretUpstreamError('FatSecret returned invalid JSON.', 502);
      }
    }

    const apiError = parseUpstreamError(parsed, credentials, response.status);
    if (apiError) {
      throw apiError;
    }

    if (!response.ok) {
      const { statusCode, errorCode } = classifyFatSecretError(undefined, response.status);
      throw new FatSecretUpstreamError(
        `FatSecret returned HTTP ${response.status} ${response.statusText}`.trim(),
        statusCode,
        undefined,
        errorCode
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new FatSecretUpstreamError('FatSecret returned an empty JSON response.', 502);
    }

    return parsed as T;
  }

  return {
    async getDiary(date: string, epochDay: number): Promise<DiaryResponse> {
      const raw = await callFatSecret<RawFatSecretDiaryResponse>('GET', 'food_entries.get.v2', {
        date: String(epochDay),
      });
      try {
        return mapDiaryResponse(raw, date, epochDay);
      } catch (err: unknown) {
        if (err instanceof SilentEmptyDiaryError) {
          throw new FatSecretUpstreamError(
            err.message,
            429,
            undefined,
            'SILENT_EMPTY_THROTTLE'
          );
        }
        throw err;
      }
    },

    async searchFoods(query: string, limit: number): Promise<SearchResponse> {
      const raw = await callFatSecret<RawFatSecretSearchResponse>('GET', 'foods.search', {
        search_expression: query,
        max_results: String(limit),
      });
      return mapSearchResponse(raw, query, limit);
    },

    async getFood(foodId: string): Promise<FoodDetailResponse> {
      const raw = await callFatSecret<RawFatSecretFoodResponse>('GET', 'food.get.v2', {
        food_id: foodId,
      });
      try {
        return mapFoodDetailResponse(raw);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Invalid food payload from FatSecret';
        throw new FatSecretUpstreamError(redactSecrets(msg, credentials), 502);
      }
    },

    async createFoodEntry(input: CreateFoodEntryInput): Promise<string> {
      const formattedUnits = formatUnitsForFatSecret(input.numberOfUnits);
      const raw = await callFatSecret<RawFatSecretFoodEntryCreateResponse>(
        'POST',
        'food_entry.create',
        {
          food_id: input.foodId,
          food_entry_name: input.foodEntryName,
          serving_id: input.servingId,
          number_of_units: formattedUnits,
          meal: input.meal,
          date: String(input.epochDay),
        }
      );
      try {
        return mapFoodEntryCreateResponse(raw);
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Invalid food_entry.create response from FatSecret';
        throw new FatSecretUpstreamError(redactSecrets(msg, credentials), 502);
      }
    },

    async deleteFoodEntry(entryId: string): Promise<void> {
      const raw = await callFatSecret<RawFatSecretFoodEntryDeleteResponse>(
        'POST',
        'food_entry.delete',
        {
          food_entry_id: entryId,
        }
      );
      try {
        mapFoodEntryDeleteResponse(raw);
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Invalid food_entry.delete response from FatSecret';
        throw new FatSecretUpstreamError(redactSecrets(msg, credentials), 502);
      }
    },

    async editFoodEntry(input: EditFoodEntryInput): Promise<void> {
      const formattedUnits = formatUnitsForFatSecret(input.numberOfUnits);
      const raw = await callFatSecret<RawFatSecretFoodEntryDeleteResponse>(
        'POST',
        'food_entry.edit',
        {
          food_entry_id: input.entryId,
          food_entry_name: input.foodEntryName,
          serving_id: input.servingId,
          number_of_units: formattedUnits,
          meal: input.meal,
        }
      );
      try {
        mapFoodEntryDeleteResponse(raw);
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Invalid food_entry.edit response from FatSecret';
        throw new FatSecretUpstreamError(redactSecrets(msg, credentials), 502);
      }
    },
  };
}
