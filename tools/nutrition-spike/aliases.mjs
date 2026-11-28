import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trLower } from './parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ALIASES_PATH = path.join(__dirname, 'aliases.tr.json');

/**
 * Load Turkish -> English aliases sorted by descending key length so multi-word
 * phrases match before individual tokens.
 */
export function loadAliases(aliasesPath = DEFAULT_ALIASES_PATH) {
  const raw = JSON.parse(fs.readFileSync(aliasesPath, 'utf8'));
  const entries = Object.entries(raw)
    .map(([tr, en]) => ({
      tr: trLower(tr).trim(),
      en: String(en).trim(),
    }))
    .filter((e) => e.tr.length > 0 && e.en.length > 0)
    .sort((a, b) => b.tr.length - a.tr.length);
  return entries;
}

/**
 * Turkish diacritic folding for tolerant fallback matching.
 */
export function foldTurkish(str) {
  return trLower(str)
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/â/g, 'a')
    .replace(/î/g, 'i')
    .replace(/û/g, 'u');
}

// Common Turkish possessive/case/adjective inflection suffixes for fallback stem matching
const TURKISH_INFLECTION_MAP = [
  [/ğü$/, 'k'],
  [/ğı$/, 'k'],
  [/ği$/, 'k'],
  [/ğu$/, 'k'],
  [/dü$/, 't'],
  [/dı$/, 't'],
  [/di$/, 't'],
  [/du$/, 't'],
  [/cı$/, 'ç'],
  [/ci$/, 'ç'],
  [/cu$/, 'ç'],
  [/cü$/, 'ç'],
  [/ları$/, ''],
  [/leri$/, ''],
  [/lar$/, ''],
  [/ler$/, ''],
  [/sı$/, ''],
  [/si$/, ''],
  [/su$/, ''],
  [/sü$/, ''],
  [/ı$/, ''],
  [/i$/, ''],
  [/u$/, ''],
  [/ü$/, ''],
];

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Map a Turkish food name to an English FatSecret search query using aliases.tr.json.
 *
 * Returns:
 * - query: final FatSecret search string
 * - expectedEnglish: translated food description
 * - matchedAliases: array of { tr, en } that fired
 * - unmatchedTokens: Turkish/non-brand tokens that did not match any alias
 */
export function mapTurkishToEnglish(foodName, aliases, { matchedBrand = null } = {}) {
  const original = String(foodName || '').trim();
  if (!original) {
    return {
      query: '',
      expectedEnglish: '',
      matchedAliases: [],
      unmatchedTokens: [],
    };
  }

  let working = trLower(original)
    .replace(/[,/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const matchedAliases = [];

  // Build lookup map for single-word aliases (exact & folded)
  const singleMap = new Map();
  const singleFoldedMap = new Map();
  const multiWordAliases = [];

  for (const entry of aliases) {
    if (entry.tr.includes(' ')) {
      multiWordAliases.push(entry);
    } else {
      singleMap.set(entry.tr, entry);
      singleFoldedMap.set(foldTurkish(entry.tr), entry);
    }
  }

  // Step 1: Replace multi-word phrases longest-first using placeholder tokens
  // so subsequent rules don't re-translate already-translated English words.
  const placeholders = [];
  for (const entry of multiWordAliases) {
    const re = new RegExp(`(^|\\s)${escapeRegex(entry.tr)}(?=$|\\s)`, 'gu');
    if (re.test(working)) {
      const idx = placeholders.length;
      placeholders.push(entry.en);
      matchedAliases.push(entry);
      working = working.replace(re, `$1__PH${idx}__`);
    }
  }

  // Step 2: Token-by-token translation for remaining words
  const tokens = working.split(/\s+/).filter(Boolean);
  const outTokens = [];
  const unmatchedTokens = [];
  const brandWords = new Set(
    matchedBrand ? trLower(matchedBrand).split(/[\s\-]+/).filter(Boolean) : [],
  );
  const turkishStopWords = new Set(['ve', 'veya', 'ile', 'ya', 'da', 'de', 'bir', 'için']);

  for (const tok of tokens) {
    const phMatch = tok.match(/^__PH(\d+)__$/);
    if (phMatch) {
      outTokens.push(placeholders[Number(phMatch[1])]);
      continue;
    }

    if (turkishStopWords.has(tok)) {
      continue;
    }

    // Exact match
    if (singleMap.has(tok)) {
      const entry = singleMap.get(tok);
      outTokens.push(entry.en);
      matchedAliases.push(entry);
      continue;
    }

    // Diacritic-folded match (e.g. "yogurt", "izgara")
    const folded = foldTurkish(tok);
    if (singleFoldedMap.has(folded)) {
      const entry = singleFoldedMap.get(folded);
      outTokens.push(entry.en);
      matchedAliases.push(entry);
      continue;
    }

    // Light Turkish inflection fallback (e.g. "pilavı" -> "pilav", "ekmeği" -> "ekmek")
    let stemmedHit = null;
    if (tok.length >= 4) {
      for (const [pattern, replacement] of TURKISH_INFLECTION_MAP) {
        if (pattern.test(tok)) {
          const candidate = tok.replace(pattern, replacement);
          if (candidate.length >= 3) {
            if (singleMap.has(candidate)) {
              stemmedHit = singleMap.get(candidate);
              break;
            }
            const foldedCand = foldTurkish(candidate);
            if (singleFoldedMap.has(foldedCand)) {
              stemmedHit = singleFoldedMap.get(foldedCand);
              break;
            }
          }
        }
      }
    }

    if (stemmedHit) {
      outTokens.push(stemmedHit.en);
      matchedAliases.push({ tr: `${tok}->${stemmedHit.tr}`, en: stemmedHit.en });
      continue;
    }

    // Keep token as-is (brand names, English loanwords like "tenders", "basmati", "zero", or unknown Turkish dishes)
    outTokens.push(tok);
    if (!brandWords.has(tok) && !/^\d+$/.test(tok)) {
      unmatchedTokens.push(tok);
    }
  }

  // Deduplicate adjacent repeated words (e.g., "fried fried" -> "fried")
  const flatWords = outTokens.join(' ').split(/\s+/).filter(Boolean);
  const deduped = [];
  for (const w of flatWords) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== w) {
      deduped.push(w);
    }
  }

  const expectedEnglish = deduped.join(' ').trim();
  const query = expectedEnglish || original;

  return {
    query,
    expectedEnglish,
    matchedAliases,
    unmatchedTokens,
  };
}
