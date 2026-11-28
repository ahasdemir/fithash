import { foldTurkish } from './aliases.mjs';

const CONTENT_STOP_WORDS = new Set([
  // English stop words & generic cooking/style adjectives
  'a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'with', 'without', 'for', 'to', 'from', 'by', 'as',
  'style', 'type', 'brand', 'food', 'dish', 'meal', 'mix', 'mixed', 'homemade', 'home', 'made',
  'plain', 'fresh', 'raw', 'cooked', 'boiled', 'fried', 'baked', 'grilled', 'roasted', 'steamed',
  'breaded', 'floured', 'sliced', 'chopped', 'diced', 'shredded', 'ground', 'whole', 'dry', 'dried',
  'low', 'high', 'fat', 'free', 'reduced', 'light', 'lite', 'diet', 'zero', 'sugar', 'unsweetened',
  'sweet', 'salted', 'unsalted', 'spicy', 'hot', 'cold', 'warm', 'classic', 'original', 'natural',
  'organic', 'traditional', 'extra', 'mini', 'jumbo', 'super', 'premium', 'special', 'regular',
  'white', 'brown', 'red', 'green', 'black', 'yellow', 'dark', 'golden',
  'turkish', 'mexican', 'mongolian', 'italian', 'american', 'greek', 'french',
  'shell', 'skin', 'skinless', 'boneless', 'bone', 'ns', 'eaten', 'added', 'serving', 'servings',
  // Turkish stop words & cooking adjectives
  've', 'veya', 'ile', 'usulu', 'isi', 'ev', 'yapimi', 'unlu', 'ekmekli', 'haslanmis', 'kizarmis',
  'izgara', 'firin', 'sade', 'taze', 'tam', 'yarim', 'yagli', 'yagsiz', 'sekersiz', 'kavrulmus',
  'kabuklu', 'sari', 'kirmizi', 'yesil', 'beyaz', 'siyah', 'kepekli', 'tava',
]);

/**
 * Simple RFC 4180 CSV parser returning array of row objects.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim().toLowerCase());

  return rows.slice(1).map((cols, idx) => {
    const obj = { rowIndex: idx + 1 };
    headers.forEach((h, i) => {
      obj[h] = cols[i] ?? '';
    });
    return {
      rowIndex: idx + 1,
      date: obj.date || '',
      meal: obj.meal || '',
      description: obj.description || '',
      kcal: Number(obj.kcal),
      protein_g: Number(obj.protein_g),
      carbs_g: Number(obj.carbs_g),
      fat_g: Number(obj.fat_g),
      explicitCategory: obj.category ? obj.category.toLowerCase() : null,
    };
  });
}

/**
 * Light English singularization for content-word matching.
 */
function singularize(word) {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (word.endsWith('oes') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('ches') || word.endsWith('shes') || word.endsWith('xes')) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) return word.slice(0, -1);
  return word;
}

/**
 * Extract normalized content words for verdict overlap checks.
 */
export function extractContentWords(text) {
  const folded = foldTurkish(String(text || ''))
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!folded) return new Set();

  const words = new Set();
  for (const raw of folded.split(' ')) {
    if (!raw || raw.length < 3 || /^\d+$/.test(raw)) continue;
    const w = singularize(raw);
    if (w.length < 3) continue;
    if (CONTENT_STOP_WORDS.has(raw) || CONTENT_STOP_WORDS.has(w)) continue;
    words.add(w);
  }
  return words;
}

function servingToGrams(serving) {
  if (!serving || !Number.isFinite(serving.metricAmount) || serving.metricAmount <= 0) {
    return null;
  }
  const unit = String(serving.metricUnit || '').toLowerCase();
  if (unit === 'g' || unit === 'ml') return serving.metricAmount;
  if (unit === 'oz') return serving.metricAmount * 28.3495;
  return null;
}

/**
 * Extract kcal per 100g from food.get.v4 servings (with search description fallback).
 */
export function extractGotKcalPer100g(foodDetail, searchHit = null) {
  const servings = foodDetail?.servings || [];

  // 1. Exact 100 g or 100 ml serving
  const exact100 = servings.find(
    (s) =>
      Number.isFinite(s.calories) &&
      s.metricAmount === 100 &&
      (s.metricUnit === 'g' || s.metricUnit === 'ml'),
  );
  if (exact100) {
    return Math.round(exact100.calories * 10) / 10;
  }

  // 2. Any serving with g or ml metric amount
  const gramServing = servings.find(
    (s) =>
      Number.isFinite(s.calories) &&
      Number.isFinite(s.metricAmount) &&
      s.metricAmount > 0 &&
      (s.metricUnit === 'g' || s.metricUnit === 'ml'),
  );
  if (gramServing) {
    return Math.round(((gramServing.calories / gramServing.metricAmount) * 100) * 10) / 10;
  }

  // 3. Any serving with oz metric amount
  const ozServing = servings.find(
    (s) =>
      Number.isFinite(s.calories) &&
      Number.isFinite(s.metricAmount) &&
      s.metricAmount > 0 &&
      s.metricUnit === 'oz',
  );
  if (ozServing) {
    const grams = ozServing.metricAmount * 28.3495;
    return Math.round(((ozServing.calories / grams) * 100) * 10) / 10;
  }

  // 4. Fallback: parse searchHit.description ("Per 100g - Calories: 165kcal ...")
  if (searchHit?.description) {
    const m = searchHit.description.match(
      /Per\s+(\d+(?:\.\d+)?)\s*(g|ml|oz)\s*-\s*Calories:\s*(\d+(?:\.\d+)?)\s*kcal/i,
    );
    if (m) {
      const amt = Number(m[1]);
      const unit = m[2].toLowerCase();
      const kcal = Number(m[3]);
      const grams = unit === 'oz' ? amt * 28.3495 : amt;
      if (grams > 0 && Number.isFinite(kcal)) {
        return Math.round(((kcal / grams) * 100) * 10) / 10;
      }
    }
  }

  return null;
}

/**
 * Compute row's implied kcal/100g.
 * Uses explicit parsed grams when present; otherwise estimates from the matched
 * food's corresponding serving size (which mathematically compares expected kcal/serving
 * against chosen kcal/serving on a common per-100g scale).
 */
export function computeExpectedKcalPer100g(row, parsed, foodDetail) {
  if (!Number.isFinite(row.kcal)) {
    return { expectedKcalPer100g: null, expectedSource: 'missing_kcal' };
  }

  if (parsed.grams != null && parsed.grams > 0) {
    return {
      expectedKcalPer100g: Math.round(((row.kcal / parsed.grams) * 100) * 10) / 10,
      expectedSource: 'explicit_g',
    };
  }

  // Count-based entry without explicit grams: try matching a serving on the chosen food
  if (parsed.count != null && parsed.count > 0 && foodDetail?.servings?.length) {
    const unit = (parsed.unit || '').toLowerCase();
    const withGrams = foodDetail.servings
      .map((s) => ({ s, grams: servingToGrams(s) }))
      .filter((x) => x.grams != null && x.grams > 0);

    let chosen = null;

    // Try direct unit name match (e.g., "medium", "large", "small", "slice", "cup")
    if (unit && unit !== 'serving' && unit !== 'porsiyon' && unit !== 'count') {
      chosen = withGrams.find(({ s }) => {
        const desc = `${s.description} ${s.measurementDescription}`.toLowerCase();
        return desc.includes(unit);
      });
    }

    // For "serving" / "porsiyon" / fallback: prefer non-100g, non-1g serving (or isDefault)
    if (!chosen) {
      const nonMetric = withGrams.filter(({ s }) => {
        const md = (s.measurementDescription || '').toLowerCase().trim();
        return md !== 'g' && md !== 'gram' && md !== 'oz' && md !== 'ml';
      });
      chosen =
        nonMetric.find(({ s }) => s.isDefault) ||
        nonMetric.find(({ s }) => (s.measurementDescription || '').toLowerCase().includes('serving')) ||
        nonMetric[0] ||
        null;
    }

    if (chosen) {
      const totalGrams = parsed.count * chosen.grams;
      return {
        expectedKcalPer100g: Math.round(((row.kcal / totalGrams) * 100) * 10) / 10,
        expectedSource: `serving_est(${chosen.s.description})`,
      };
    }
  }

  return { expectedKcalPer100g: null, expectedSource: 'no_grams' };
}

/**
 * Evaluate a single row against the FatSecret search hit + food.get.v4 detail.
 */
export function evaluateRow({ row, parsed, mapped, searchHits, foodDetail, error = null }) {
  const topHit = searchHits && searchHits.length > 0 ? searchHits[0] : null;
  const chosenName = foodDetail
    ? [foodDetail.brandName, foodDetail.name].filter(Boolean).join(' - ')
    : topHit
      ? [topHit.brandName, topHit.name].filter(Boolean).join(' - ')
      : null;

  const gotKcalPer100g = extractGotKcalPer100g(foodDetail, topHit);
  const { expectedKcalPer100g, expectedSource } = computeExpectedKcalPer100g(row, parsed, foodDetail);

  // kcal +/-25% match check
  let kcalDiffPct = null;
  let kcalMatch = false;
  if (expectedKcalPer100g != null && gotKcalPer100g != null) {
    if (expectedKcalPer100g <= 5 && gotKcalPer100g <= 5) {
      kcalDiffPct = 0;
      kcalMatch = true;
    } else if (expectedKcalPer100g > 0) {
      kcalDiffPct = Math.round((((gotKcalPer100g - expectedKcalPer100g) / expectedKcalPer100g) * 100) * 10) / 10;
      kcalMatch = Math.abs(kcalDiffPct) <= 25;
    } else {
      kcalDiffPct = Infinity;
      kcalMatch = false;
    }
  }

  // Content word overlap check
  const expectedWords = new Set([
    ...extractContentWords(mapped.expectedEnglish),
    ...extractContentWords(parsed.foodName),
  ]);
  const chosenWords = extractContentWords(chosenName || '');
  const sharedWords = [...expectedWords].filter((w) => chosenWords.has(w));
  const wordMatch = sharedWords.length > 0;

  // A name overlap alone is not a match: "İçim Yoğurt" -> generic "Yogurt"
  // is a different food with a different kcal density. Require the energy
  // density to agree; keep the name check only as a secondary signal.
  const isMatch = Boolean(topHit && !error && kcalMatch);
  const verdict = isMatch ? 'MATCH' : (kcalMatch === null ? 'NO_KCAL' : (wordMatch ? 'WEAK' : 'MISS'));

  let matchReason = 'miss';
  if (error) {
    matchReason = 'error';
  } else if (!topHit) {
    matchReason = 'no_hit';
  } else if (kcalMatch && wordMatch) {
    matchReason = 'kcal+word';
  } else if (kcalMatch) {
    matchReason = 'kcal';
  } else if (wordMatch) {
    matchReason = 'word';
  }

  const category = row.explicitCategory === 'branded' || row.explicitCategory === 'generic'
    ? row.explicitCategory
    : parsed.category;

  // Severity score for ranking worst rows (higher = worse)
  const absDiff = Number.isFinite(kcalDiffPct) ? Math.abs(kcalDiffPct) : 150;
  let severity = 0;
  if (error || !topHit) {
    severity = 1000;
  } else if (!isMatch) {
    severity = 500 + Math.min(absDiff, 450);
  } else if (!kcalMatch && wordMatch) {
    // Matched on word only, kcal off by >25%
    severity = 200 + Math.min(absDiff, 250);
  } else if (kcalMatch && !wordMatch) {
    severity = 100 + absDiff;
  } else {
    severity = absDiff;
  }

  return {
    rowIndex: row.rowIndex,
    date: row.date,
    meal: row.meal,
    description: row.description,
    category,
    parsed,
    query: mapped.query,
    matchedAliases: mapped.matchedAliases,
    unmatchedTokens: mapped.unmatchedTokens,
    hitCount: searchHits ? searchHits.length : 0,
    chosenFood: chosenName || '(no match)',
    chosenFoodId: topHit?.foodId || null,
    chosenFoodType: foodDetail?.foodType || topHit?.foodType || null,
    expectedKcalPer100g,
    expectedSource,
    gotKcalPer100g,
    kcalDiffPct,
    kcalMatch,
    wordMatch,
    sharedWords,
    verdict,
    matchReason,
    severity,
    error,
  };
}

/**
 * Compute aggregate statistics, category split, worst rows, and alias recommendations.
 */
export function summarizeResults(results) {
  const total = results.length;
  const matched = results.filter((r) => r.verdict === 'MATCH').length;
  const bothMatched = results.filter((r) => r.kcalMatch && r.wordMatch).length;
  const kcalOnlyMatched = results.filter((r) => r.kcalMatch && !r.wordMatch).length;
  const wordOnlyMatched = results.filter((r) => !r.kcalMatch && r.wordMatch).length;

  const branded = results.filter((r) => r.category === 'branded');
  const generic = results.filter((r) => r.category !== 'branded');

  const rate = (arr) => {
    const m = arr.filter((r) => r.verdict === 'MATCH').length;
    return {
      matched: m,
      total: arr.length,
      pct: arr.length > 0 ? Math.round((m / arr.length) * 1000) / 10 : 0,
    };
  };

  const worstFive = [...results]
    .sort((a, b) => b.severity - a.severity || a.rowIndex - b.rowIndex)
    .slice(0, 5);

  // Gather candidate missing aliases from missed/weak rows and any unmatched non-ASCII Turkish tokens
  const missingTokenCounts = new Map();
  for (const r of results) {
    for (const tok of r.unmatchedTokens || []) {
      const hasTurkishDiacritic = /[çğıöşü]/i.test(tok);
      const weight =
        r.verdict === 'MISS'
          ? 4
          : !r.kcalMatch
            ? 2
            : hasTurkishDiacritic
              ? 1
              : 0;
      if (weight === 0) continue;
      const prev = missingTokenCounts.get(tok) || { token: tok, score: 0, examples: [] };
      prev.score += weight;
      if (prev.examples.length < 3 && !prev.examples.includes(r.description)) {
        prev.examples.push(r.description);
      }
      missingTokenCounts.set(tok, prev);
    }
  }
  const suggestedAliases = [...missingTokenCounts.values()]
    .sort((a, b) => b.score - a.score || a.token.localeCompare(b.token));

  return {
    overall: {
      matched,
      total,
      pct: total > 0 ? Math.round((matched / total) * 1000) / 10 : 0,
      bothMatched,
      kcalOnlyMatched,
      wordOnlyMatched,
    },
    split: {
      branded: rate(branded),
      generic: rate(generic),
    },
    worstFive,
    suggestedAliases,
  };
}
