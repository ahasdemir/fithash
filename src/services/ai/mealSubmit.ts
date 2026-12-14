/**
 * Meal submission orchestrator connecting on-device Gemini free-text parsing
 * with FitHash's existing FatSecret resolver (`resolveFoodClause`), local
 * deterministic fallback (`parseMealInput` + `resolveMealInput`), and existing
 * write path (`executeConfirmWrite` with duplicate guard, idempotency, and
 * post-write diary verification).
 */

import { pick } from '../../i18n/core';
import {
  ConfirmItem,
  ConfirmSheetPhase,
  DiaryDay,
  ExplicitCookingState,
  FatSecretClient,
  FoodPreferenceRecord,
  MealType,
  ParsedFoodClause,
  TurkishErrorCopy,
  classifyBrand,
  detectExplicitCookingState,
  executeConfirmWrite,
  foldTurkishDiacritics,
  generateIdempotencyKey,
  mapFatSecretErrorToTurkish,
  parseMealInput,
  resolveFoodClause,
  resolveMealInput,
} from '../fatsecret';
import {
  AiBadOutputError,
  AiMealItem,
  AiNotConfiguredError,
  AiTimeoutError,
  AiUpstreamError,
  parseMealText,
} from './geminiText';
import { hasAiKey } from './keyStore';

export const AI_FALLBACK_TOAST = 'AI kullanılamadı, yerel ayrıştırma';

export function getAiFallbackToast(): string {
  return pick(AI_FALLBACK_TOAST, 'AI unavailable, using local parser');
}

/**
 * Kısa, teşhis edilebilir bir düşüş mesajı üretir: kullanıcı "AI çalışmadı"
 * yerine HTTP kodunu veya zaman aşımını görür. Anahtar yoksa sessiz kalır.
 */
export function buildFallbackToast(err: unknown): string {
  if (err instanceof AiNotConfiguredError) {
    return getAiFallbackToast();
  }
  if (err instanceof AiUpstreamError) {
    if (err.status === 429 || err.status === 503) {
      return pick('AI şu an yoğun, yerel ayrıştırma', 'AI is busy right now, using local parser');
    }
    return err.status > 0
      ? pick(
          `AI hatası (HTTP ${err.status}), yerel ayrıştırma`,
          `AI error (HTTP ${err.status}), using local parser`
        )
      : pick('AI ağ hatası, yerel ayrıştırma', 'AI network error, using local parser');
  }
  if (err instanceof AiTimeoutError) {
    return pick('AI zaman aşımı, yerel ayrıştırma', 'AI timed out, using local parser');
  }
  if (err instanceof AiBadOutputError) {
    return pick(
      'AI yanıtı okunamadı, yerel ayrıştırma',
      'Could not read AI response, using local parser'
    );
  }
  return getAiFallbackToast();
}

const RESOLVE_CONCURRENCY = 3;

export interface AutoLoggedSummary {
  writtenCount: number;
  skippedCount: number;
  writtenEntryIds: string[];
  diary: DiaryDay | null;
}

export interface SubmitMealTextParams {
  text: string;
  date: string;
  meal: MealType;
  /** FatSecret client used for search/food detail resolution (e.g. cachedClient). */
  resolveClient: FatSecretClient;
  /** Authoritative FatSecret client used for live diary reads and writes. */
  writeClient: FatSecretClient;
  prefsMap?: Record<string, FoodPreferenceRecord>;
  signal?: AbortSignal;
  /** Optional dependency overrides for unit testing. */
  hasAiKeyFn?: () => Promise<boolean>;
  parseMealTextFn?: (text: string, opts?: { signal?: AbortSignal }) => Promise<AiMealItem[]>;
}

export type SubmitMealTextResult =
  | {
      kind: 'empty';
    }
  | {
      /** Local deterministic parser path (key absent, or AI failed and fell back). */
      kind: 'local_confirm';
      sessionKey: string;
      items: ConfirmItem[];
      /** Non-null when AI failed and we fell back to local parsing. */
      fallbackToast: string | null;
    }
  | {
      /** Every AI item resolved with high confidence and was auto-logged cleanly. */
      kind: 'ai_auto_logged';
      sessionKey: string;
      writtenCount: number;
      skippedCount: number;
      writtenEntryIds: string[];
      diary: DiaryDay | null;
    }
  | {
      /**
       * AI path needs the existing confirm sheet for unresolved / low-confidence
       * items (or to retry/queue failed writes or refresh diary).
       */
      kind: 'ai_needs_confirm';
      sessionKey: string;
      phase: ConfirmSheetPhase;
      items: ConfirmItem[];
      error: TurkishErrorCopy | null;
      autoLogged: AutoLoggedSummary;
    };

/**
 * Converts a validated `AiMealItem` into a `ParsedFoodClause` compatible with
 * the existing `resolveFoodClause` and `evaluateConfidenceGates` pipeline.
 */
export function aiMealItemToClause(item: AiMealItem): ParsedFoodClause {
  const foodName = item.food_name.trim();
  const raw = `${item.grams} g ${foodName}`;
  const normalizedClause = foldTurkishDiacritics(foodName || raw);
  const { category, matchedBrand } = classifyBrand(foodName, raw);
  const explicitState: ExplicitCookingState =
    item.cooking_state === 'cooked'
      ? 'cooked'
      : item.cooking_state === 'raw'
        ? 'raw'
        : detectExplicitCookingState(foodName);

  return {
    raw,
    foodName,
    normalizedClause,
    grams: item.grams,
    count: null,
    unit: 'g',
    gramsPerUnit: null,
    isLiquid: false,
    category,
    matchedBrand,
    explicitState,
  };
}

/**
 * Resolves AI-parsed meal items using the EXISTING `resolveFoodClause` with the
 * same concurrency cap (3) as `resolveMealInput`, then splits into:
 * - `confidentItems`: FatSecret `auto_accepted` AND model confidence !== `'low'`
 * - `reviewItems`: unresolved, `needs_review`, or model confidence === `'low'`
 */
export async function resolveAndPartitionAiItems(
  aiItems: readonly AiMealItem[],
  client: FatSecretClient,
  prefsMap: Record<string, FoodPreferenceRecord> = {},
  signal?: AbortSignal
): Promise<{ confidentItems: ConfirmItem[]; reviewItems: ConfirmItem[] }> {
  if (aiItems.length === 0) {
    return { confidentItems: [], reviewItems: [] };
  }

  const resolvedItems: ConfirmItem[] = new Array(aiItems.length);
  let cursor = 0;

  async function worker() {
    while (cursor < aiItems.length) {
      const idx = cursor++;
      const clause = aiMealItemToClause(aiItems[idx]);
      resolvedItems[idx] = await resolveFoodClause(clause, client, prefsMap, {
        signal,
      });
    }
  }

  const workerCount = Math.min(RESOLVE_CONCURRENCY, aiItems.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const confidentItems: ConfirmItem[] = [];
  const reviewItems: ConfirmItem[] = [];

  for (let i = 0; i < aiItems.length; i++) {
    const aiItem = aiItems[i];
    const resolved = resolvedItems[i];
    const hasCandidate =
      resolved.selectedCandidateIndex >= 0 &&
      Boolean(resolved.candidates[resolved.selectedCandidateIndex]);

    const isConfident =
      resolved.status === 'auto_accepted' &&
      aiItem.confidence !== 'low' &&
      hasCandidate;

    if (isConfident) {
      confidentItems.push(resolved);
    } else if (resolved.status === 'auto_accepted' && aiItem.confidence === 'low') {
      reviewItems.push({
        ...resolved,
        status: 'needs_review',
        reviewReasonCode: 'VERIFY_QUANTITY',
        reviewReasonLabel: pick('Düşük güven', 'Low confidence'),
      });
    } else {
      reviewItems.push(resolved);
    }
  }

  return { confidentItems, reviewItems };
}

/**
 * Runs the full meal text submission flow:
 * - No AI key: runs existing local deterministic parser + resolver -> confirm sheet.
 * - AI key present: calls `parseMealText`, resolves via existing `resolveFoodClause`,
 *   auto-logs confident items via existing `executeConfirmWrite` (respecting live diary
 *   read, 5% duplicate guard, idempotency, and post-write read-back), and opens the
 *   confirm sheet ONLY for unresolved / low-confidence (or failed) items.
 * - AI failure: falls back cleanly to the local deterministic parser + resolver with
 *   `AI_FALLBACK_TOAST`.
 */
export async function submitMealText(
  params: SubmitMealTextParams
): Promise<SubmitMealTextResult> {
  const {
    text,
    date,
    meal,
    resolveClient,
    writeClient,
    prefsMap = {},
    signal,
    hasAiKeyFn = hasAiKey,
    parseMealTextFn = parseMealText,
  } = params;

  const trimmed = text.trim();
  if (trimmed.length < 2) {
    return { kind: 'empty' };
  }

  const runLocalFallback = async (
    fallbackToast: string | null
  ): Promise<SubmitMealTextResult> => {
    const parsed = parseMealInput(trimmed);
    if (parsed.length === 0) {
      return { kind: 'empty' };
    }
    const items = await resolveMealInput(trimmed, resolveClient, {
      prefsMap,
      signal,
    });
    return {
      kind: 'local_confirm',
      sessionKey: generateIdempotencyKey(),
      items,
      fallbackToast,
    };
  };

  const configured = await hasAiKeyFn();
  if (!configured) {
    return runLocalFallback(null);
  }

  let aiItems: AiMealItem[];
  try {
    aiItems = await parseMealTextFn(trimmed, { signal });
  } catch (err) {
    return runLocalFallback(buildFallbackToast(err));
  }

  const { confidentItems, reviewItems } = await resolveAndPartitionAiItems(
    aiItems,
    resolveClient,
    prefsMap,
    signal
  );

  const sessionKey = generateIdempotencyKey();

  if (confidentItems.length === 0) {
    return {
      kind: 'ai_needs_confirm',
      sessionKey,
      phase: 'REVIEWING',
      items: reviewItems,
      error: null,
      autoLogged: {
        writtenCount: 0,
        skippedCount: 0,
        writtenEntryIds: [],
        diary: null,
      },
    };
  }

  const writeResult = await executeConfirmWrite({
    sessionKey,
    date,
    meal,
    items: confidentItems,
    client: writeClient,
    signal,
  });

  const writtenEntryIds = writeResult.items
    .filter(
      i =>
        i.status === 'written' &&
        typeof i.writtenEntryId === 'string' &&
        i.writtenEntryId.trim().length > 0
    )
    .map(i => i.writtenEntryId!.trim());

  // Any write failure or pre-write diary read failure opens the confirm sheet with
  // the same sessionKey so retry / idempotency reconciliation / offline queue work.
  if (writeResult.fatalError !== null || writeResult.failedCount > 0) {
    const phase: ConfirmSheetPhase =
      writeResult.writtenCount > 0 ? 'PARTIAL_FAILURE' : 'PROXY_ERROR';
    return {
      kind: 'ai_needs_confirm',
      sessionKey,
      phase,
      items: [...writeResult.items, ...reviewItems],
      error: writeResult.fatalError ?? mapFatSecretErrorToTurkish(new Error('network')),
      autoLogged: {
        writtenCount: 0,
        skippedCount: 0,
        writtenEntryIds: [],
        diary: writeResult.diary,
      },
    };
  }

  // Writes succeeded, post-write diary refresh failed, and nothing left to review.
  if (writeResult.diaryRefreshError !== null && reviewItems.length === 0) {
    return {
      kind: 'ai_needs_confirm',
      sessionKey,
      phase: 'REFRESH_FAILED',
      items: writeResult.items,
      error: writeResult.diaryRefreshError,
      autoLogged: {
        writtenCount: 0,
        skippedCount: 0,
        writtenEntryIds: [],
        diary: null,
      },
    };
  }

  // All confident items auto-logged cleanly and no items need user review.
  if (reviewItems.length === 0) {
    return {
      kind: 'ai_auto_logged',
      sessionKey,
      writtenCount: writeResult.writtenCount,
      skippedCount: writeResult.skippedCount,
      writtenEntryIds,
      diary: writeResult.diary,
    };
  }

  // Mixed batch: confident items were auto-logged; open confirm sheet ONLY for reviewItems.
  return {
    kind: 'ai_needs_confirm',
    sessionKey: generateIdempotencyKey(),
    phase: 'REVIEWING',
    items: reviewItems,
    error: null,
    autoLogged: {
      writtenCount: writeResult.writtenCount,
      skippedCount: writeResult.skippedCount,
      writtenEntryIds,
      diary: writeResult.diary,
    },
  };
}
