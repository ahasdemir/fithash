/**
 * Direct on-device Gemini free-text meal parser.
 *
 * Calls the Gemini REST API directly from the device using the user's own API key
 * stored in `expo-secure-store`. Produces strictly food names, gram weights,
 * confidence, cooking state, and optional notes — NEVER nutrition facts or IDs.
 */

import { pick } from '../../i18n/core';
import { getAiKey, getAiModel } from './keyStore';

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
export const DEFAULT_AI_TIMEOUT_MS = 45_000;

export const MIN_AI_ITEMS = 1;
export const MAX_AI_ITEMS = 12;
export const MIN_AI_GRAMS = 1;
export const MAX_AI_GRAMS = 2000;

const MAX_FOOD_NAME_LENGTH = 150;
const MAX_NOTE_LENGTH = 300;
const MAX_UPSTREAM_RESPONSE_BYTES = 1024 * 1024; // 1 MB

export type AiConfidence = 'high' | 'medium' | 'low';
export type AiCookingState = 'raw' | 'cooked' | 'packaged' | null;

export interface AiMealItem {
  food_name: string;
  grams: number;
  confidence: AiConfidence;
  cooking_state: AiCookingState;
  note: string | null;
}

export interface ParseMealTextOptions {
  signal?: AbortSignal;
  /** Optional timeout override in ms (defaults to 20_000 ms). */
  timeoutMs?: number;
}

const VALID_CONFIDENCE = new Set<AiConfidence>(['high', 'medium', 'low']);
const VALID_COOKING_STATES = new Set<Exclude<AiCookingState, null>>([
  'raw',
  'cooked',
  'packaged',
]);

export const AI_SYSTEM_PROMPT = [
  'You are a Turkish meal-logging parser that converts free-text meal descriptions into structured food names and gram weight estimates.',
  '',
  'SINGLE RESPONSIBILITY & STRICT PROHIBITION:',
  '- Your ONLY job is to identify food items and estimate their weight in grams.',
  '- NEVER output calories, kcal, protein, fat, carbohydrates, carbs, macros, fiber, sodium, sugar, FatSecret IDs, or serving IDs in any field or in notes.',
  '',
  'OUTPUT FORMAT (strict JSON object, no markdown or commentary):',
  '{"items":[{"food_name":"string","grams":150,"confidence":"high"|"medium"|"low","cooking_state":"raw"|"cooked"|"packaged"|null,"note":"string"|null}]}',
  '',
  'RULES:',
  '- Return between 1 and 12 items. Never return 0 items and never exceed 12 items.',
  '- grams must be a whole integer between 1 and 2000.',
  '- Write food_name in natural Turkish exactly as a user in Turkey would say it (e.g. "tavuk göğsü", "pilav", "mercimek çorbası", "yoğurt", "ekmek").',
  '- Do NOT invent brand names unless the user text explicitly names a brand.',
  '- Assume Turkish home cooking (ev yemeği) and typical Turkish portions unless stated otherwise.',
  '- Distinguish raw vs cooked weight carefully: cooked meat/poultry weighs ~25-30% less than raw (for example, a cooked chicken breast weighs ~25-30% less than raw), while cooked grains/legumes (pilav, makarna, mercimek) weigh ~2.5-3x more than dry.',
  '- When the user describes a plated or eaten meal without specifying raw weight, estimate the cooked weight (cooking_state: "cooked") and note the assumption briefly in note when helpful.',
  '- When unsure about portion size, cooking method, or hidden ingredients, return lower confidence ("medium" or "low") and explain briefly in note instead of inventing false precision.',
].join('\n');

export const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      minItems: MIN_AI_ITEMS,
      maxItems: MAX_AI_ITEMS,
      items: {
        type: 'OBJECT',
        properties: {
          food_name: { type: 'STRING' },
          grams: { type: 'INTEGER' },
          confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
          cooking_state: {
            type: 'STRING',
            enum: ['raw', 'cooked', 'packaged'],
            nullable: true,
          },
          note: { type: 'STRING', nullable: true },
        },
        required: ['food_name', 'grams', 'confidence', 'cooking_state', 'note'],
      },
    },
  },
  required: ['items'],
} as const;

export class AiNotConfiguredError extends Error {
  constructor(message = pick('AI API anahtarı tanımlı değil.', 'AI API key is not configured.')) {
    super(message);
    this.name = 'AiNotConfiguredError';
  }
}

export class AiTimeoutError extends Error {
  constructor(message = pick('AI isteği zaman aşımına uğradı.', 'AI request timed out.')) {
    super(message);
    this.name = 'AiTimeoutError';
  }
}

export class AiUpstreamError extends Error {
  public readonly status: number;

  constructor(status: number, message?: string) {
    super(
      message ??
        pick(
          `AI servisi hata döndürdü (HTTP ${status}).`,
          `AI service returned an error (HTTP ${status}).`
        )
    );
    this.name = 'AiUpstreamError';
    this.status = status;
  }
}

export class AiBadOutputError extends Error {
  constructor(message = pick('AI yanıtı geçerli biçimde değil.', 'AI response is not in a valid format.')) {
    super(message);
    this.name = 'AiBadOutputError';
  }
}

/**
 * Redacts the API key (raw and URI-encoded forms) from error messages.
 */
export function redactAiSecret(text: string, apiKey?: string): string {
  if (!apiKey) return text;
  const variants = [...new Set([apiKey, encodeURIComponent(apiKey)])]
    .filter(v => v.length > 0)
    .sort((a, b) => b.length - a.length);
  let sanitized = text;
  for (const secret of variants) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  return sanitized;
}

function sanitizeText(value: string, maxLength: number): string {
  return value
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function normalizeCookingState(value: unknown): AiCookingState {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AiBadOutputError('Item "cooking_state" must be a string or null.');
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === '') return null;
  if (VALID_COOKING_STATES.has(normalized as Exclude<AiCookingState, null>)) {
    return normalized as Exclude<AiCookingState, null>;
  }
  return null;
}

function normalizeNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AiBadOutputError('Item "note" must be a string or null.');
  }
  const sanitized = sanitizeText(value, MAX_NOTE_LENGTH);
  return sanitized.length > 0 ? sanitized : null;
}

function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 2;
}

/**
 * Parses and strictly validates model JSON output, constructing allowlisted
 * `AiMealItem` objects so any kcal/macro/ID fields returned by the model are
 * stripped and never forwarded.
 */
export function validateAndNormalizeAiItems(rawModelText: string): AiMealItem[] {
  const cleaned = stripJsonCodeFences(rawModelText);
  if (!cleaned) {
    throw new AiBadOutputError('AI model returned an empty response.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new AiBadOutputError('AI model returned malformed JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AiBadOutputError('AI model output must be a JSON object.');
  }

  const rawItems = (parsed as Record<string, unknown>).items;
  if (!Array.isArray(rawItems)) {
    throw new AiBadOutputError('AI model output is missing an "items" array.');
  }
  if (rawItems.length < MIN_AI_ITEMS || rawItems.length > MAX_AI_ITEMS) {
    throw new AiBadOutputError(
      `AI model returned ${rawItems.length} items; expected between ${MIN_AI_ITEMS} and ${MAX_AI_ITEMS}.`
    );
  }

  return rawItems.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AiBadOutputError(`Item at index ${idx} must be a JSON object.`);
    }
    const obj = entry as Record<string, unknown>;

    if (typeof obj.food_name !== 'string') {
      throw new AiBadOutputError(`Item at index ${idx} is missing a string "food_name".`);
    }
    const foodName = sanitizeText(obj.food_name, MAX_FOOD_NAME_LENGTH);
    if (!foodName) {
      throw new AiBadOutputError(`Item at index ${idx} has an empty "food_name".`);
    }

    if (typeof obj.grams !== 'number' || !Number.isFinite(obj.grams)) {
      throw new AiBadOutputError(`Item at index ${idx} has a non-numeric "grams" value.`);
    }
    const roundedGrams = Math.round(obj.grams);
    if (roundedGrams < MIN_AI_GRAMS || roundedGrams > MAX_AI_GRAMS) {
      throw new AiBadOutputError(
        `Item at index ${idx} has "grams" (${obj.grams}) outside the allowed range ${MIN_AI_GRAMS}..${MAX_AI_GRAMS}.`
      );
    }

    if (typeof obj.confidence !== 'string') {
      throw new AiBadOutputError(`Item at index ${idx} is missing "confidence".`);
    }
    const confidence = obj.confidence.trim().toLowerCase() as AiConfidence;
    if (!VALID_CONFIDENCE.has(confidence)) {
      throw new AiBadOutputError(
        `Item at index ${idx} has invalid "confidence" ("${obj.confidence}").`
      );
    }

    const cookingState = normalizeCookingState(obj.cooking_state);
    const note = normalizeNote(obj.note);

    // Explicit allowlist construction: strips kcal, calories, protein, fat, carbs,
    // macros, food_id, serving_id, and any other unexpected properties.
    return {
      food_name: foodName,
      grams: roundedGrams,
      confidence,
      cooking_state: cookingState,
      note,
    };
  });
}

function extractGeminiText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    throw new AiBadOutputError('Gemini response payload is not an object.');
  }
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new AiBadOutputError('Gemini returned no candidates.');
  }
  const first = candidates[0] as {
    content?: { parts?: Array<{ text?: unknown; thought?: unknown }> };
  };
  const parts = first?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new AiBadOutputError('Gemini candidate contained no content parts.');
  }
  const text = parts
    .filter(p => p && typeof p.text === 'string' && p.thought !== true)
    .map(p => p.text as string)
    .join('');
  if (!text.trim()) {
    throw new AiBadOutputError('Gemini candidate contained no text output.');
  }
  return text;
}

async function readResponseTextBounded(response: Response): Promise<string> {
  const contentLength = response.headers?.get('content-length');
  if (contentLength) {
    const parsedLen = Number(contentLength);
    if (Number.isFinite(parsedLen) && parsedLen > MAX_UPSTREAM_RESPONSE_BYTES) {
      throw new AiUpstreamError(response.status, pick('AI servisi yanıtı boyut sınırını aştı.', 'AI service response exceeded the size limit.'));
    }
  }
  const text = await response.text();
  if (getUtf8ByteLength(text) > MAX_UPSTREAM_RESPONSE_BYTES) {
    throw new AiUpstreamError(response.status, pick('AI servisi yanıtı boyut sınırını aştı.', 'AI service response exceeded the size limit.'));
  }
  return text;
}

/**
 * Calls Gemini directly on-device to parse a free-text meal description into
 * structured `AiMealItem[]` (food names and gram estimates only).
 */
const FALLBACK_MODELS = ['gemini-3-flash-preview', 'gemini-3.1-flash-lite'];
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const OVERALL_BUDGET_MS = 60_000;
const RETRY_BACKOFF_MS = 700;

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Tek bir model için tek bir istek atar; ağ/timeout/HTTP hatalarını tipli
 * hatalara çevirir. Retry ve model düşürme kararı çağıran tarafta verilir.
 */
async function callModelOnce(
  model: string,
  requestBody: unknown,
  apiKey: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<AiMealItem[]> {
  const url = `${DEFAULT_GEMINI_BASE_URL}/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  let response: Response;
  let responseText: string;
  try {
    response = await globalThis.fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
    responseText = await readResponseTextBounded(response);
  } catch (err: unknown) {
    if (
      err instanceof AiNotConfiguredError ||
      err instanceof AiTimeoutError ||
      err instanceof AiUpstreamError ||
      err instanceof AiBadOutputError
    ) {
      throw err;
    }

    const isAbort =
      timedOut ||
      controller.signal.aborted ||
      (err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message)));
    if (isAbort) {
      throw new AiTimeoutError(
        timedOut ? pick('AI isteği zaman aşımına uğradı.', 'AI request timed out.') : pick('AI isteği iptal edildi.', 'AI request was cancelled.')
      );
    }

    const rawMsg = err instanceof Error ? err.message : 'Network error calling AI provider';
    throw new AiUpstreamError(0, pick(`AI ağ hatası: ${redactAiSecret(rawMsg, apiKey)}`, `AI network error: ${redactAiSecret(rawMsg, apiKey)}`));
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  if (!response.ok) {
    const snippet = redactAiSecret(responseText.slice(0, 200), apiKey).trim();
    throw new AiUpstreamError(
      response.status,
      snippet
        ? pick(`AI servisi HTTP ${response.status} döndürdü: ${snippet}`, `AI service returned HTTP ${response.status}: ${snippet}`)
        : pick(`AI servisi HTTP ${response.status} döndürdü.`, `AI service returned HTTP ${response.status}.`)
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch {
    throw new AiBadOutputError(pick('AI servisi geçersiz JSON zarfı döndürdü.', 'AI service returned an invalid JSON envelope.'));
  }

  const modelText = extractGeminiText(payload);
  return validateAndNormalizeAiItems(modelText);
}

/**
 * Gemini'yi cihaz üzerinden çağırır: seçili model başarısız olursa (503/429/
 * 5xx/timeout) bir kez tekrar dener, sonra yedek modellere düşer. Toplam süre
 * OVERALL_BUDGET_MS ile sınırlıdır; aksi halde kullanıcı boşuna bekler.
 */
export async function parseMealText(
  text: string,
  opts?: ParseMealTextOptions
): Promise<AiMealItem[]> {
  const apiKey = await getAiKey();
  if (!apiKey) {
    throw new AiNotConfiguredError();
  }

  const trimmedText = String(text ?? '').trim();
  if (!trimmedText) {
    throw new AiBadOutputError(pick('Yemek açıklaması boş olamaz.', 'Meal description cannot be empty.'));
  }

  const primaryModel = await getAiModel();
  const models = [...new Set([primaryModel, ...FALLBACK_MODELS])].filter(
    m => typeof m === 'string' && m.trim().length > 0
  );

  const userPrompt = [
    'Locale: tr-TR',
    'Parse the following meal description into Turkish food names and gram estimates.',
    'Return only the JSON object with "items" (no calories, no macros, no IDs).',
    '',
    `Meal description: ${trimmedText}`,
  ].join('\n');

  const requestBody = {
    systemInstruction: {
      parts: [{ text: AI_SYSTEM_PROMPT }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: GEMINI_RESPONSE_SCHEMA,
    },
  };

  const timeoutMs = opts?.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const startedAt = Date.now();
  let lastError: unknown = null;

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (Date.now() - startedAt > OVERALL_BUDGET_MS) {
        throw lastError ?? new AiTimeoutError();
      }

      try {
        return await callModelOnce(model, requestBody, apiKey, timeoutMs, opts?.signal);
      } catch (err) {
        lastError = err;
        const retryable =
          err instanceof AiTimeoutError ||
          (err instanceof AiUpstreamError &&
            (err.status === 0 || RETRYABLE_STATUS.has(err.status)));

        if (!retryable || attempt === 1) {
          break;
        }
        await delay(RETRY_BACKOFF_MS);
      }
    }
  }

  throw lastError ?? new AiUpstreamError(0, pick('AI servisi yanıt vermedi.', 'AI service did not respond.'));
}
