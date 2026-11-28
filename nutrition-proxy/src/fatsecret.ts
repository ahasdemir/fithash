import {
  mapDiaryResponse,
  mapFoodDetailResponse,
  mapFoodEntryCreateResponse,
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
  RawFatSecretFoodResponse,
  RawFatSecretSearchResponse,
  SearchResponse,
} from './types.js';

export class FatSecretUpstreamError extends Error {
  public readonly statusCode: number;
  public readonly upstreamCode?: number;

  constructor(message: string, statusCode = 502, upstreamCode?: number) {
    super(message);
    this.name = 'FatSecretUpstreamError';
    this.statusCode = statusCode;
    this.upstreamCode = upstreamCode;
  }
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

function parseUpstreamError(
  payload: unknown,
  credentials: FatSecretCredentials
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

  // Map all FatSecret OAuth, scope, IP-allowlist, and upstream API errors to 502.
  return new FatSecretUpstreamError(formatted, 502, upstreamCode);
}

export function createFatSecretClient(options: FatSecretClientOptions): FatSecretClient {
  const apiUrl = options.apiUrl;
  const credentials = options.credentials;
  const timeoutMs = options.timeoutMs ?? 15_000;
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
    try {
      response = await fetchFn(requestUrl, {
        method: httpMethod,
        headers,
        body: httpMethod === 'POST' ? encodedParams : undefined,
        signal: controller.signal,
      });
    } catch (err: unknown) {
      const isAbort =
        err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
      if (isAbort) {
        throw new FatSecretUpstreamError('FatSecret API request timed out.', 504);
      }
      const rawMsg = err instanceof Error ? err.message : 'Network error calling FatSecret API';
      throw new FatSecretUpstreamError(
        `FatSecret network error: ${redactSecrets(rawMsg, credentials)}`,
        502
      );
    } finally {
      if (timer) clearTimeout(timer);
    }

    const responseText = await response.text();
    let parsed: unknown = null;
    if (responseText.trim().length > 0) {
      try {
        parsed = JSON.parse(responseText);
      } catch {
        if (!response.ok) {
          throw new FatSecretUpstreamError(
            `FatSecret returned HTTP ${response.status}: ${redactSecrets(responseText.slice(0, 200), credentials)}`,
            502
          );
        }
        throw new FatSecretUpstreamError('FatSecret returned invalid JSON.', 502);
      }
    }

    // FatSecret reports OAuth/scope/parameter errors in `{ error: { code, message } }`,
    // frequently with HTTP 200 OK or HTTP 401/403. Always map them to 502.
    const apiError = parseUpstreamError(parsed, credentials);
    if (apiError) {
      throw apiError;
    }

    if (!response.ok) {
      throw new FatSecretUpstreamError(
        `FatSecret returned HTTP ${response.status} ${response.statusText}`.trim(),
        502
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
      return mapDiaryResponse(raw, date, epochDay);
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
      const raw = await callFatSecret<RawFatSecretFoodEntryCreateResponse>(
        'POST',
        'food_entry.create',
        {
          food_id: input.foodId,
          food_entry_name: input.foodEntryName,
          serving_id: input.servingId,
          number_of_units: String(input.numberOfUnits),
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
  };
}
