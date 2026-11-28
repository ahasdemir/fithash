# FatSecret Nutrition Logging Path — Prioritised Flaw Audit

**Audit date:** 2026-11-28  
**Scope:** End-to-end FatSecret logging path — mobile client (`src/services/fatsecret/*`, `src/constants/fatsecret.ts`), UI (`src/screens/NutritionTab.tsx`, `App.tsx`), proxy (`nutrition-proxy/src/*`, `nutrition-proxy/test/*`), evaluation spike (`tools/nutrition-spike/*`), and proxy contract (`docs/fatsecret-proxy.md`).  
**Mode:** Read-only audit. No application code was modified.

---

## Executive Summary

Today the logging path is **half-built and unsafe to enable for writes**:

- **Proxy (`nutrition-proxy/src/server.ts`)** already exposes `POST /log` calling FatSecret `food_entry.create`, **with zero authentication on `0.0.0.0` + wildcard CORS**, no idempotency, no `DELETE`/`PATCH`, flattened `502` upstream errors, and silent zero-underflow on tiny weights.
- **Mobile client & UI (`src/services/fatsecret/client.ts`, `src/screens/NutritionTab.tsx`)** are still strictly read-only (`GET /diary`, `GET /search`). `units.ts` exists in `src/` but is unwired; `LogFoodRequest` is a type-only stub whose schema has already drifted from the proxy; `getFood` does not exist in the client.
- **Spike (`tools/nutrition-spike/*`)** holds the larger Turkish alias map (97 entries vs 53 in `src/`), quantity parser, and kcal-density evaluation logic — none of which is shared with `src/` or `nutrition-proxy/`, and even the spike blindly evaluates only `searchHits[0]`.

**Summary count:** 5 Blockers · 5 High · 3 Medium · 1 Bundled Nit (14 ranked items covering all 11 live-spike findings plus 3 cross-layer audit discoveries).

---

## Verification Matrix: 11 Live-Spike Findings vs Actual Code

| # | Live-Spike Finding (28.11.2026) | Codebase Status | Reality in Code | Ranked Flaw |
|---:|---|---|---|---|
| 1 | `number_of_units` differs by serving type (gram = grams, count = count) | **Partially handled** | `units.ts` implements the empirical rule in both proxy & client, and proxy `POST /log` applies it when `grams` is passed. **However**, client `units.ts` is unwired, `POST /log` raw `number_of_units` bypasses guards, `docs/fatsecret-proxy.md` still specifies `numberOfUnits`, `ml` & descriptive gram servings break, and spike `evaluator.mjs:243` ignores `serving.numberOfUnits`. | [F-03](#f-03-blocker--number_of_units-semantic-traps-bypassable-raw-mode--contract-drift) |
| 2 | No idempotency on `food_entry.create` | **Not handled** | Zero `Idempotency-Key`, zero dedupe, zero write ledger. Worsened by a **10 s client timeout vs 30 s proxy `POST /log` worst-case**. | [F-02](#f-02-blocker--zero-idempotency-on-writes--clientproxy-timeout-inversion) |
| 3 | Partial failure on multi-item logging (no rollback, no per-item status) | **Not handled** | Single-item `POST /log` only (`readJsonBody` rejects arrays); no `DELETE /diary/:entryId` (`food_entry.delete`); no client batch state machine. | [F-05](#f-05-blocker--no-multi-item-partial-failure-handling-or-rollback-delete-missing) |
| 4 | Double logging with native FatSecret app (reconcile via `GET /diary`) | **Partially handled** | `GET /diary` exposes `food_entry_id`, `food_id`, `serving_id`, `date_int`, `meal`, macros. **Missing:** `AppState` foreground refresh, pre-write reconciliation/duplicate prompt, ETag/hash, and `DELETE`/`PATCH`. | [F-07](#f-07-high--no-reconciliation-against-native-fatsecret-app-stale-diary--double-logging) |
| 5 | Date semantics (`Europe/Istanbul` local day; 23:30 dinner stays today) | **Already handled in `date.ts`; broken in UI** | Both `nutrition-proxy/src/date.ts` and `src/services/fatsecret/date.ts` correctly compute `Europe/Istanbul` local days via `Intl.DateTimeFormat` + DST-free `Date.UTC` epoch-day math. **Bug:** `NutritionTab.tsx:81` freezes `targetDate` on mount across midnight and hardcodes `"Bugün"`. | [F-11](#f-11-medium--date-semantics-handled-in-datets-but-nutritiontab-freezes-today-across-midnight) |
| 6 | Rounding (`number_of_units` 3 dp causes kcal drift / 0 kcal on tiny items) | **Partially handled (with zero-underflow bug)** | `roundUnits` rounds to 3 dp with **no post-rounding `> 0` check** (`0.1 g` on a 240 g cup → `0`), raw `number_of_units` is unrounded (emits `"1e-7"`), and no post-write kcal reconciliation exists. | [F-04](#f-04-blocker--rounding-underflows-tiny-weights-to-0--unbounded-raw-units) |
| 7 | Serving selection (no gram serving / oz or cup lacking metric weight) | **Partially handled** | Proxy validates `serving_id` (`400 INVALID_SERVING`) and rejects unconvertible `grams` (`400 UNCONVERTIBLE_SERVING`). **Missing:** `getFood()` in client, serving hints (`is_gram_based`/`grams_per_unit`/`is_default`), `ml` support, safe fallback to count mode. | [F-08](#f-08-high--incomplete-serving-selection-path-missing-getfood-hints--ml-fallback) |
| 8 | Turkish search quality (`"tavuk gogsu"` → marinade, `"Banvit pilic"` → Pili Nuts) | **Partially handled** | Client `resolveSearchQuery` maps `"tavuk gogsu"` → `"chicken breast"`, **but** its 53-entry map is diverged from the spike's 97-entry map, lacks `piliç`, keeps quantity prefixes, spike `aliases.mjs` fails to fold multi-word phrases (`"tavuk gogsu"` → `"chicken gogsu"`), and **no kcal-density scoring or auto-selection gate** exists anywhere. | [F-06](#f-06-high--turkish-search-quality-gaps--zero-kcal-density-auto-selection-gate) |
| 9 | Post-write truth (UI must re-read day; read failure must not mislead user) | **Not handled** | Proxy `POST /log` returns only IDs + units (no macros/totals, no diary re-read). Client/UI have no write flow or split-failure recovery state. | [F-09](#f-09-high--no-post-write-truth-verification-or-split-failure-recovery-ux) |
| 10 | Error mapping (proxy flattens upstream failures to `502`) | **Partially handled** | Proxy pre-validates `date`/`meal`/`serving_id` as `400`, **but** `fatsecret.ts:112-113,200-205` flattens ALL upstream FatSecret errors (auth `401`, rate limit `429`, invalid `food_id` `106`, bad params `101/102`) to `502`. Client drops `error.code`/`upstreamCode`; UI ignores `FatSecretClientError`. | [F-10](#f-10-high--flattened-502-error-mapping-across-proxy-client-and-ui) |
| 11 | No offline queue and no conflict handling | **Not handled** | Zero `AsyncStorage`/SQLite persistence for nutrition, no `NetInfo`, no pending-write outbox, no cached diary fallback, no edit/delete conflict handling. | [F-12](#f-12-medium--no-offline-queue-cached-diary-fallback-or-conflict-handling) |

---

## Prioritised Flaw Catalogue

### Blockers

---

#### F-01 [Blocker] — Unauthenticated Open Write Proxy (`0.0.0.0` + Wildcard CORS + Cleartext Default)
*Audit discovery (deployment & security blocker for enabling writes).*

- **Severity:** `blocker`
- **Blast radius:** **Wrong data / Duplicate / Unauthorized diary access** — any host able to reach port `8787` (or any browser tab via CORS `*`) can read and write the single configured user's FatSecret diary; release Android builds also fail to connect to plain `http://`.
- **Evidence:**
  - `nutrition-proxy/src/config.ts:8` — `DEFAULT_HOST = '0.0.0.0'`.
  - `nutrition-proxy/src/server.ts:35-37,137-139` — sets `'Access-Control-Allow-Origin': '*'` on all responses and `OPTIONS` preflights.
  - `nutrition-proxy/src/server.ts:129-359` — zero authentication middleware on `GET /diary`, `GET /search`, `GET /food/:id`, or `POST /log`.
  - `nutrition-proxy/src/config.ts:50-76` — holds one static user's `FATSECRET_TOKEN` / `FATSECRET_TOKEN_SECRET` server-side.
  - `src/services/fatsecret/client.ts:447-452` — sends only `{ Accept: 'application/json' }`, no bearer/API key header.
  - `src/constants/fatsecret.ts:18-19` — defaults `FATSECRET_PROXY_BASE_URL` to `'http://localhost:8787'`; `android/app/src/main/AndroidManifest.xml` does not enable cleartext HTTP (only debug does), and `localhost` on a physical phone points to the phone itself.
- **Smallest correct fix:**
  1. Add a required `PROXY_API_KEY` env var in `nutrition-proxy/src/config.ts` and enforce `Authorization: Bearer <token>` using `crypto.timingSafeEqual` for all routes except `GET /health`.
  2. Default `HOST` to `'127.0.0.1'` (or require explicit bind behind TLS reverse proxy) and remove wildcard `Access-Control-Allow-Origin: *` (allow only configured origins via `CORS_ALLOWED_ORIGIN`, empty by default for native mobile).
  3. Send `Authorization: Bearer ...` from `src/services/fatsecret/client.ts` (sourced from runtime/secure storage or build-time config for single-user personal deploys), and reject non-HTTPS URLs in production builds (`!__DEV__`).

---

#### F-02 [Blocker] — Zero Idempotency on Writes + Client/Proxy Timeout Inversion
*Live-spike Finding #2 — **Not handled**.*

- **Severity:** `blocker`
- **Blast radius:** **Duplicate** — any retry after a transient drop or timeout silently creates a second FatSecret entry.
- **Evidence:**
  - `nutrition-proxy/src/server.ts:229-344` — `POST /log` has no `Idempotency-Key` header/field, no dedupe store, and no pre-write check.
  - `nutrition-proxy/src/server.ts:37,139` — CORS `Access-Control-Allow-Headers` is `'Content-Type, Accept'` (blocks `Idempotency-Key` from browser/webview clients).
  - **Timeout inversion:** `src/constants/fatsecret.ts:22` sets mobile client timeout to **`10_000 ms`**, while `nutrition-proxy/src/config.ts:9` / `nutrition-proxy/src/fatsecret.ts:118` sets **`15_000 ms` per upstream call** — and `POST /log` makes **two sequential upstream calls** (`client.getFood(foodId)` at `server.ts:293`, then `client.createFoodEntry(...)` at `server.ts:324`), totaling up to **30 s**. If `getFood` takes 4 s and `createFoodEntry` takes 7 s, the mobile client aborts with `TIMEOUT` at 10 s while FatSecret commits at 11 s. The user retries and logs twice.
  - `nutrition-proxy/src/fatsecret.ts:181-184` — `clearTimeout(timer)` runs in `finally` right after `fetchFn()` headers arrive, **before** `await response.text()` on line 184, so a stalled response body can hang indefinitely.
  - `src/services/fatsecret/types.ts:185-192` — `LogFoodRequest` has no `idempotencyKey`.
- **Reproduction:** Simulate `getFood` latency 5 s + `food_entry.create` latency 6 s on the proxy → mobile client throws `TIMEOUT` at 10 s → retry sends a second `POST /log` → `GET /diary` shows 2 identical entries with distinct `food_entry_id`s.
- **Smallest correct fix:**
  1. Require `Idempotency-Key` (UUIDv4, 16–64 chars) on `POST /log` and add `Idempotency-Key` + `Authorization` to `Access-Control-Allow-Headers`.
  2. Persist a small SQLite (or atomic JSON file) idempotency table on the proxy keyed by `idempotency_key` (`state: 'in_flight' | 'committed'`, `request_hash`, `response_json`, `created_at`, 24 h TTL):
     - Same key + same `request_hash` + `committed` → replay cached `201` response without calling FatSecret.
     - Same key + different `request_hash` → `409 IDEMPOTENCY_CONFLICT`.
     - Same key + `in_flight` (prior attempt died mid-flight) → `GET food_entries.get.v2` for `epochDay`, check for a matching `(food_id, serving_id, meal, number_of_units)` added since `created_at` before deciding whether to return `409 WRITE_UNCERTAIN` or proceed.
  3. Fix timeout hierarchy: proxy per-call timeout `10_000 ms` (wrapping `response.text()` inside the same `AbortController` timer), total `POST /log` budget `22_000 ms`, mobile client write timeout `28_000 ms`.

---

#### F-03 [Blocker] — `number_of_units` Semantic Traps, Bypassable Raw Mode & Contract Drift
*Live-spike Finding #1 — **Partially handled**.*

- **Severity:** `blocker`
- **Blast radius:** **Wrong data** (silent 100× under-logging, e.g., `2 g` instead of `200 g`; failed liquid logging; client/proxy payload mismatch).
- **Evidence:**
  - **What is already handled:** `nutrition-proxy/src/units.ts:54-105` and `src/services/fatsecret/units.ts:55-115` correctly implement the empirical rule (gram-based servings return raw `grams`; count-based servings divide by `metric_serving_amount / baseUnits`), and `nutrition-proxy/src/server.ts:293-312` applies it when `grams` is sent.
  - **Gap 1 — Raw `number_of_units` bypasses all unit-safety guards (`nutrition-proxy/src/server.ts:314-316`):** When a caller sends `number_of_units` / `numberOfUnits`, line 315 executes `numberOfUnits = requestedUnits!` with zero verification against `isGramBasedServing(serving)`.
  - **Gap 2 — Contract drift encourages the unsafe path:** `docs/fatsecret-proxy.md:190-215` and `src/services/fatsecret/types.ts:185-192` document `POST /log` as taking `numberOfUnits` (never mentioning `grams`), and document response `{ entryId, date, epochDay }` while `nutrition-proxy/src/server.ts:333-341` returns `{ food_entry_id, food_id, serving_id, number_of_units, meal, date, epochDay }`.
  - **Gap 3 — Client `units.ts` is completely unwired:** `gramToUnits` / `isGramBasedServing` in `src/services/fatsecret/units.ts` are exported by `index.ts` but never imported by `client.ts` or `NutritionTab.tsx`.
  - **Gap 4 — Three edge-case bugs inside `units.ts` (both copies):**
    1. `isGramBasedServing` (`nutrition-proxy/src/units.ts:54-60`, `src/services/fatsecret/units.ts:55-62`): if FatSecret returns `measurement_description: "100 g"`, `GRAM_UNITS.has("100 g")` is `false` and it returns `false` early without testing `PURE_GRAM_DESC_RE`. With missing `number_of_units`, `gramsToNumberOfUnits(200, serving)` divides by `100` → **`2` (100× under-log)**.
    2. If `measurement_description` is `null`, `number_of_units` is `null`, `metric_serving_amount: 100`, `metric_serving_unit: "g"`, and `description: "100 g (cooked)"`, `PURE_GRAM_DESC_RE` fails, `baseUnits` defaults to `1`, and `200 g` returns **`2` instead of `200`**.
    3. Liquid `ml` servings (`"100 ml"`, `measurement_description: "ml"`, `metric_serving_unit: "ml"`) are unhandled (`units.ts:34-37`, confirmed in `nutrition-proxy/test/units.test.ts:95-106`) and fail with `400 UNCONVERTIBLE_SERVING`, even though `src/services/fatsecret/types.ts:32` documents `metricUnit` as `"g", "ml", "oz"`.
    4. `PURE_OZ_DESC_RE` (`nutrition-proxy/src/units.ts:113-120`, `src/services/fatsecret/units.ts:120-127`) defaults missing `number_of_units` to `1`, causing `"3 oz"` to divide by `3 * 28.3495` (blocks of 3 oz) instead of `28.3495` (ounces), contradicting the branch right above it (`units.ts:109-111`).
  - **Gap 5 — Spike bug (`tools/nutrition-spike/evaluator.mjs:243`):** `const totalGrams = parsed.count * chosen.grams` ignores `chosen.s.numberOfUnits` (2×/N× error on `"2 slices"` servings).
- **Smallest correct fix:**
  1. Standardise `POST /log` on `grams` for weight-based logging, and when `number_of_units` is sent (count mode), require `unit_mode: 'count'` and reject if `isGramBasedServing(serving)` is true (`400 USE_GRAMS_FOR_GRAM_SERVING`), preventing any caller from sending `"2"` to a `"100 g"` serving.
  2. Fix `isGramBasedServing` to also match `PURE_GRAM_DESC_RE` on `measurement_description` and anchored leading gram patterns like `/^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|grams?)\b/i` when `metric_serving_unit === 'g'`; add symmetric `ml` handling (`isMlBasedServing` / `ml` request field or density-explicit rule); fix `PURE_OZ_DESC_RE` `baseUnits`.
  3. Update `docs/fatsecret-proxy.md` and `src/services/fatsecret/types.ts` to match the exact wire schema (`grams` vs `number_of_units` + canonical response fields).

---

#### F-04 [Blocker] — Rounding Underflows Tiny Weights to `0` & Unbounded Raw Units
*Live-spike Finding #6 — **Partially handled (with concrete bugs)**.*

- **Severity:** `blocker`
- **Blast radius:** **Wrong data** (silent `0 kcal` ghost entries or upstream `502` rejection on `number_of_units=0` / `"1e-7"`, plus kcal drift between UI preview and FatSecret diary).
- **Evidence:**
  - `nutrition-proxy/src/units.ts:43-45,66-124` & `src/services/fatsecret/units.ts:43-45,73-132`:
    ```ts
    function roundUnits(value: number): number {
      return Math.round(value * 1000) / 1000;
    }
    ```
    No check ensures the rounded output is `> 0`. Passing `grams: 0.1` against a `240 g` cup serving computes `0.1 / 240 = 0.0004166...` → **`roundUnits` returns `0`**, which `nutrition-proxy/src/server.ts:324` passes straight to `food_entry.create` as `number_of_units="0"`.
  - `nutrition-proxy/src/server.ts:88-97,315` & `nutrition-proxy/src/fatsecret.ts:257`: Direct `number_of_units` is never rounded or range-capped. `number_of_units: 0.0000001` passes `parsePositiveFiniteNumber` and serialises via `String(1e-7)` as **`"1e-7"`** (scientific notation); `1e300` serialises as `"1e+300"`.
  - `src/services/fatsecret/client.ts:293-312` vs `src/screens/NutritionTab.tsx:43-50,267`: `computeMacroTotals` sums raw floats and rounds once, while each row renders `Math.round(entry.calories)` (tiny items `< 0.5 kcal` render as `0 kcal` and displayed row calories disagree with totals by ±1–N kcal).
- **Reproduction:** `POST /log` with `{ food_id: "4500", serving_id: "s_cup", grams: 0.03, meal: "Breakfast", date: "2026-11-28" }` (`80 g` cup → `0.000375` → rounds to `0`) sends `number_of_units=0` to FatSecret.
- **Smallest correct fix:**
  1. In `roundUnits` / `gramsToNumberOfUnits` (both proxy and client), verify `rounded >= 0.001` (or throw `RangeError` → `400 UNIT_UNDERFLOW` when `rounded === 0`), and bound `number_of_units` to `[0.001, 10_000]` (and `grams` to `[0.1, 10_000]`).
  2. Format `number_of_units` in `nutrition-proxy/src/fatsecret.ts:257` using `input.numberOfUnits.toFixed(3).replace(/\.?0+$/, '')` so scientific notation can never reach FatSecret.
  3. Warn in UI if converted serving units cause `> 2%` or `>= 1 kcal` rounding drift relative to the requested gram weight (or prefer a gram-based serving whenever one exists, where `grams` is exact to 0.1 g).

---

#### F-05 [Blocker] — No Multi-Item Partial Failure Handling or Rollback (`DELETE` Missing)
*Live-spike Finding #3 — **Not handled**.*

- **Severity:** `blocker`
- **Blast radius:** **Wrong data / Silent loss / Duplicate** — logging a 3-item meal leaves item 1 committed, item 2 failed, item 3 unattempted/unknown, with no per-item status and no way to undo item 1 inside FitHash.
- **Evidence:**
  - `nutrition-proxy/src/server.ts:81-83` — `readJsonBody` explicitly rejects JSON arrays (`400 BAD_REQUEST`).
  - `nutrition-proxy/src/server.ts:229-344` — only single-item `POST /log` exists.
  - `nutrition-proxy/src/fatsecret.ts:42-47` — `FatSecretClient` implements only `getDiary`, `searchFoods`, `getFood`, `createFoodEntry`; **no `deleteFoodEntry` (`food_entry.delete`) or `editFoodEntry` (`food_entry.edit`)**.
  - `src/services/fatsecret/types.ts:185-199` & `src/services/fatsecret/client.ts:71-76` — no batch request/response types, no per-item status tracking.
- **Smallest correct fix:**
  1. Add `DELETE /diary/:entryId` calling FatSecret `food_entry.delete` (`food_entry_id`) in `nutrition-proxy/src/fatsecret.ts` and `server.ts`.
  2. In `src/services/fatsecret/client.ts`, implement `logMealItems(items[])` as sequential per-item `POST /log` calls (each with its own stable `Idempotency-Key`), returning per-item results: `{ item, status: 'committed' | 'failed' | 'unknown', entryId?, error? }`.
  3. Surface per-item status in the confirmation sheet with two explicit actions: **"Retry failed items only"** (reusing the same `Idempotency-Key` for `'unknown'` items, never re-sending `'committed'` items) and **"Undo logged items"** (calling `DELETE /diary/:entryId` on committed IDs).

---

### High Severity

---

#### F-06 [High] — Turkish Search Quality Gaps & Zero Kcal-Density Auto-Selection Gate
*Live-spike Finding #8 — **Partially handled**.*

- **Severity:** `high`
- **Blast radius:** **Wrong data** — users or an automated pipeline silently log wrong foods (e.g., marinade for `"tavuk gogsu"`, Pili Nuts for `"Banvit pilic"`).
- **Evidence:**
  - **Split, diverged alias maps:** `src/constants/fatsecret.ts:35-89` hardcodes 53 aliases, completely disconnected from `tools/nutrition-spike/aliases.tr.json:1-99` (97 entries). Missing in `src/`: `piliç`, `piliç göğsü`, `tavuk`, `döner`, `simit`, `hamsi`, `pirinç pilavı`, and all cooking adjectives (`ızgara`, `fırın`, `kızarmış`). Conflicting targets: `kaşar peyniri` → `'cheddar cheese'` (`fatsecret.ts:66`) vs `'kashkaval cheese'` (`aliases.tr.json:20`); `pilav` → `'cooked white rice'` vs `'rice pilaf'`.
  - **`"Banvit pilic"` failure:** `pilic` is absent from `DEFAULT_TURKISH_FOOD_ALIASES`, so `src/services/fatsecret/client.ts:115-167` sends `"Banvit pilic"` verbatim (returning Pili Nuts on FatSecret). Meanwhile `tools/nutrition-spike/aliases.mjs:82-210` turns it into hybrid `"banvit chicken"`.
  - **`"tavuk gogsu"` split behavior:** Works in `src/services/fatsecret/client.ts:115-167` (`"chicken breast"`), **but fails in `tools/nutrition-spike/aliases.mjs:117-125`** because `multiWordAliases` matches only exact `trLower` strings without diacritic folding (`"tavuk gogsu"` → `"chicken gogsu"`).
  - **Query corruption & regex bugs:**
    - `src/services/fatsecret/client.ts:154-165` leaves leading quantities inside queries (`"200g tavuk göğsü"` → `"200g chicken breast"`), mutates `replaced` in place (allowing cascading re-substitutions), and fails on Turkish inflections (`peynirli`, `yumurtalı`).
    - `tools/nutrition-spike/parser.mjs:234,242` uses ASCII `\b` after Turkish letters (`ı`, `ç`), breaking `su bardağı`, `yemek kaşığı`, `tatlı kaşığı`, `çay kaşığı`, and `avuç`.
  - **Proxy & ranking gaps:** `nutrition-proxy/src/fatsecret.ts:223-229` calls legacy `foods.search` (v1) verbatim with no `region`/`language`. Neither `src/` nor `nutrition-proxy/` has any kcal-density scoring or candidate ranking — and even `tools/nutrition-spike/cli.mjs:176-179` & `evaluator.mjs:252,296` blindly inspect only `searchHits[0]` and let `isMatch` pass without `wordMatch`.
- **Smallest correct fix:**
  1. Maintain one canonical Turkish alias JSON (merging `aliases.tr.json` + `DEFAULT_TURKISH_FOOD_ALIASES`, adding `piliç`, `piliç göğsü`, `göğüs`, and Turkish brand stripping when falling back to generic search) imported by `src/` (and reusable by the spike).
  2. Strip leading weight/count tokens before search, fold multi-word keys before matching, and use placeholder tokens (like `aliases.mjs:121`) so replacements never cascade.
  3. **Gate auto-selection:** Never auto-select a FatSecret food unless (a) content-word overlap is non-empty AND (b) `gotKcalPer100g` is within ±25% of expected density (when known) or within the food-category plausible range; otherwise require explicit user selection from the top 5 candidates showing `kcal / 100 g` and `Generic` vs `Brand` badges.

---

#### F-07 [High] — No Reconciliation Against Native FatSecret App (Stale Diary & Double Logging)
*Live-spike Finding #4 — **Partially handled**.*

- **Severity:** `high`
- **Blast radius:** **Duplicate** — entries logged directly in the FatSecret mobile app are invisible until manual pull-to-refresh, causing users to log the same meal twice.
- **Evidence:**
  - `src/screens/NutritionTab.tsx:87-129` — `loadDiary` runs only on mount and manual pull-to-refresh; **no `AppState` foreground listener** exists in `NutritionTab.tsx` or `App.tsx`.
  - No pre-write `GET /diary` check or duplicate warning exists anywhere in `client.ts` or `NutritionTab.tsx`.
  - `nutrition-proxy/src/server.ts:30-40` emits no `ETag` or diary version hash; `nutrition-proxy/src/mappers.ts:81,122-123` does not filter malformed entries with empty `food_entry_id`; `nutrition-proxy/src/types.ts:29-42` omits `brand_name` (present in `docs/fatsecret-proxy.md:78`).
- **Smallest correct fix:**
  1. Subscribe to React Native `AppState` (`nextState === 'active'`) in `NutritionTab.tsx` to silently re-fetch `GET /diary` whenever the user returns from another app (like FatSecret), showing a subtle "Son güncelleme: HH:MM" timestamp.
  2. Before executing `POST /log`, ensure the day's diary was fetched within the last 30 s (else fetch `GET /diary?date=...` first) and check for an existing entry in the same `meal` with the same `food_id` (or normalized name + kcal within ±15%). If found, show a one-tap confirmation ("Bu öğünde zaten kayıtlı — yine de ekle?").
  3. Filter empty `food_entry_id` rows in `nutrition-proxy/src/mappers.ts:122-123`.

---

#### F-08 [High] — Incomplete Serving Selection Path (Missing `getFood`, Hints & `ml` Fallback)
*Live-spike Finding #7 — **Partially handled**.*

- **Severity:** `high`
- **Blast radius:** **Wrong data / UX crash** — picking a non-gram serving without metric weight either fails at write time (`400 UNCONVERTIBLE_SERVING`) or mis-scales macros.
- **Evidence:**
  - `src/services/fatsecret/client.ts:71-76` — exposes no `getFood(foodId)` method, even though proxy `GET /search` (`nutrition-proxy/src/mappers.ts:134-158`) returns **no `servings[]`** (contradicting `docs/fatsecret-proxy.md:130-163`), forcing a `GET /food/:id` call before logging.
  - `src/services/fatsecret/client.ts:358-375` — `mapFoodSearchItem` blindly takes `const firstServing = servings?.[0]` with no gram preference.
  - `nutrition-proxy/src/types.ts:67-76` — `FoodServing` omits `is_default`, `is_gram_based`, `grams_per_unit`, and `supports_grams`, forcing the client to re-derive proxy rules.
  - `nutrition-proxy/src/units.ts:121-123` & `src/services/fatsecret/units.ts:128-130` — throws an uncaught `Error` on `ml` servings or count servings lacking `metric_serving_amount`.
  - `src/services/fatsecret/client.ts:362,397` — `.filter(item => item.foodId.length > 0 || item.name.length > 0)` is a no-op because line 362 defaults `name` to `'Unknown food'`, letting items with empty `foodId` slip into the UI.
- **Smallest correct fix:**
  1. Add `getFood(foodId): Promise<FoodDetail>` to `src/services/fatsecret/client.ts` calling `GET /food/:id`, and fix the empty-`foodId` filter at `client.ts:397` to `item.foodId.length > 0`.
  2. Enrich `FoodServing` in `nutrition-proxy/src/mappers.ts:168-186` with computed `{ is_gram_based, grams_per_unit, supports_grams }` (single source of truth from `nutrition-proxy/src/units.ts`).
  3. Add a deterministic `selectDefaultServing(servings)` helper: (1) `100 g` / `1 g` gram serving → (2) any gram serving → (3) count serving with `grams_per_unit != null` → (4) default count serving with UI locked to count input (gram input disabled, never silently converting).

---

#### F-09 [High] — No Post-Write Truth Verification or Split-Failure Recovery UX
*Live-spike Finding #9 — **Not handled**.*

- **Severity:** `high`
- **Blast radius:** **Duplicate / UX confusion** — if `food_entry.create` succeeds (`201`) but the subsequent `GET /diary` fails, surfacing a generic error tricks the user into re-submitting and duplicating the entry.
- **Evidence:**
  - `nutrition-proxy/src/server.ts:333-342` — `POST /log` returns `201 Created` with only `{ food_entry_id, food_id, serving_id, number_of_units, meal, date, epochDay }`; it does not return stored `calories`/`macros`/`food_entry_description` and does not re-read `food_entries.get.v2`.
  - `src/services/fatsecret/client.ts` & `src/screens/NutritionTab.tsx` — no write path or post-write refresh exists. Even on read-only pull-to-refresh failure (`NutritionTab.tsx:100-115,313-381,545-558`), stale daily totals remain visible at the top while the meal list below is replaced by an error card.
- **Smallest correct fix:**
  1. In `POST /log`, perform a best-effort post-write `client.getDiary(canonicalDate, epochDay)` (or return computed macros from the already-fetched `serving` alongside `diary_reloaded: boolean` + `diary?: DiaryResponse`).
  2. In the mobile client/UI, strictly separate write confirmation from diary refresh: once `201` with `food_entry_id` arrives, mark the entry **Saved**, lock/reset the submit action for that `Idempotency-Key`, and if the post-write `GET /diary` fails, keep the entry visibly rendered as "Kaydedildi (günlük yenilenemedi)" with a **Refresh** button — never a "Retry log" button.

---

#### F-10 [High] — Flattened `502` Error Mapping Across Proxy, Client, and UI
*Live-spike Finding #10 — **Partially handled**.*

- **Severity:** `high`
- **Blast radius:** **UX / Misdirected retries / Silent auth breakage** — permanent validation errors (`400`), revoked OAuth tokens (`401`), quota exhaustion (`429`), and transient FatSecret outages (`502`/`504`) all look identical to the client and user.
- **Evidence:**
  - **What is handled:** `nutrition-proxy/src/server.ts:236-312` locally validates `date`, `meal` (`parseStrictMeal`), `grams`/`number_of_units`, and `serving_id` (`400 INVALID_SERVING`, `400 UNCONVERTIBLE_SERVING`).
  - **Proxy flattening:** `nutrition-proxy/src/fatsecret.ts:112-113` explicitly comments `// Map all FatSecret OAuth, scope, IP-allowlist, and upstream API errors to 502.` and returns HTTP `502` for every FatSecret `{ error: { code } }` payload — including OAuth/token/scope errors (codes `2, 5, 7, 8, 9, 13, 14, 21`), rate limits (code `12`), invalid `food_id` (code `106`), and parameter validation errors (codes `101, 102, 107, 108`). `fatsecret.ts:200-205` also flattens upstream HTTP `401`/`403`/`429`/`400` to `502`, violating `docs/fatsecret-proxy.md:101,175,235`.
  - **Envelope drift & silent `500`s:** `nutrition-proxy/src/server.ts:49` emits `error.upstreamCode` while `docs/fatsecret-proxy.md:32` documents `error.upstreamStatus`. `server.ts:356` returns `500 INTERNAL_ERROR` without logging the underlying exception.
  - **Client discards structured codes:** `src/services/fatsecret/client.ts:406-419,477-480` (`extractErrorMessage`) strips `error.code` and `error.upstreamCode`, collapsing all non-2xx responses into `FatSecretClientError('HTTP_ERROR', detail, status)`.
  - **UI ignores `FatSecretClientError`:** `src/screens/NutritionTab.tsx:107-115` uses a fragile English regex `/failed to fetch|.../i` instead of `err.code`; `runSearch` (`lines 147-155`) displays raw English messages straight to the user.
- **Smallest correct fix:**
  1. Add a FatSecret error-code mapping table in `nutrition-proxy/src/fatsecret.ts:parseUpstreamError`:
     - Auth/OAuth/scope/IP (`2, 5, 7, 8, 9, 13, 14, 21` or upstream HTTP `401`/`403`) → `401 UPSTREAM_AUTH_ERROR`
     - Rate limit (`12` or upstream HTTP `429`) → `429 RATE_LIMITED` (forward `Retry-After` if present)
     - Parameter/validation (`101, 102, 107, 108`) → `400 UPSTREAM_VALIDATION_ERROR`
     - Missing entity (`106`) → `404 UPSTREAM_NOT_FOUND`
     - Everything else → `502 UPSTREAM_ERROR`
  2. Log unexpected `500` errors on the proxy (redacted via `redactSecrets`).
  3. Preserve `serverCode` (`error.code`) and `upstreamCode` on `FatSecretClientError`, expose `isRetryable`, and switch `NutritionTab.tsx` error UI on `err.code`/`err.status` (e.g., show "FatSecret oturumu yenilenmeli" on `401` with no retry loop).

---

### Medium Severity

---

#### F-11 [Medium] — Date Semantics Handled in `date.ts`, but `NutritionTab` Freezes "Today" Across Midnight
*Live-spike Finding #5 — **Already handled in `date.ts`; broken in UI**.*

- **Severity:** `medium`
- **Blast radius:** **Wrong data** (a meal logged at `00:05` after leaving the tab open from `23:30` lands on yesterday) + **UX**.
- **Evidence:**
  - **Already handled:** `nutrition-proxy/src/date.ts:11-115` and `src/services/fatsecret/date.ts:34-127` resolve `(year, month, day)` in `Europe/Istanbul` via `Intl.DateTimeFormat('en-CA', { timeZone })` and compute `Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)`. At `23:30 Europe/Istanbul` (`20:30 UTC`) the day stays today; at `00:30 Europe/Istanbul` (`21:30 UTC` previous day) it advances to tomorrow (verified by `nutrition-proxy/test/date.test.ts:25-40`).
  - **UI midnight freeze (`src/screens/NutritionTab.tsx:81`):** `const targetDate = useMemo(() => date ?? getTodayDateString(), [date]);` is evaluated once on mount. If kept mounted past 00:00 Istanbul, pulls/writes stay pinned to yesterday while `NutritionTab.tsx:303,535,563` still render `"Bugün"`.
  - **Minor proxy/app gaps:** `nutrition-proxy/src/config.ts:69` never validates `FATSECRET_TIMEZONE` at boot; `nutrition-proxy/src/date.ts:108-115` does not reject pre-1970 (`epochDay < 0`); the rest of FitHash (`src/services/storage.ts:27-33`) uses device local timezone rather than `Europe/Istanbul`.
- **Smallest correct fix:**
  1. Store `selectedDate` in state (with prev/next day navigation), refresh default "today" via `getTodayDateString()` on `AppState` `'active'` and pull-to-refresh, and label `"Bugün"` only when `selectedDate === getTodayDateString()`.
  2. Validate `FATSECRET_TIMEZONE` at proxy startup (`new Intl.DateTimeFormat('en-CA', { timeZone })`) and reject `epochDay < 0` with `400`.

---

#### F-12 [Medium] — No Offline Queue, Cached Diary Fallback, or Conflict Handling
*Live-spike Finding #11 — **Not handled**.*

- **Severity:** `medium`
- **Blast radius:** **Silent loss / UX** — logging in a gym basement or on flaky cellular loses drafted meals and leaves the Nutrition tab blank.
- **Evidence:**
  - `src/services/storage.ts:7-15` — `AsyncStorage` persists workouts/routines/PRs only; zero nutrition cache or queue keys.
  - `package.json` — no connectivity listener (`@react-native-community/netinfo` absent).
  - `nutrition-proxy/src/server.ts` — no `PATCH`/`DELETE` or ETag/versioning for conflict detection.
- **Smallest correct fix:**
  1. Cache the last fetched `DiaryDay` per `YYYY-MM-DD` in `AsyncStorage` (`@fithash/nutrition_diary_<date>`) so the Nutrition tab opens immediately offline with a stale-cache indicator.
  2. For writes, persist a small FIFO outbox in `AsyncStorage` (`@fithash/nutrition_outbox`) storing `{ idempotencyKey, targetDate, payload, createdAt, attempts }` — freezing `targetDate` at capture time so a 23:30 offline dinner still logs to today if flushed next morning.
  3. Flush the outbox on app foreground / pull-to-refresh / manual retry: before posting each queued item, run the F-07 pre-write `GET /diary` dedupe check; if a matching entry already exists (e.g., user logged it in FatSecret while offline), mark the queued item `conflict` for user resolution ("Atla / Yine de ekle") instead of auto-duplicating.

---

#### F-13 [Medium] — Proxy Input Validation Gaps, Unbounded Reads & 2× Quota Cost on `POST /log`
*Audit discovery.*

- **Severity:** `medium`
- **Blast radius:** **Availability / Quota exhaustion / UX** — malformed IDs hit FatSecret unnecessarily, every write costs 2 upstream calls, and stalled responses or keep-alive sockets can hang the proxy.
- **Evidence:**
  - `nutrition-proxy/src/server.ts:99-107,236-237` — `POST /log` uses `parseRequiredId` (accepts negative floats or 50 KB strings) instead of `FOOD_ID_RE` (`server.ts:11,220`); `food_entry_name` (`server.ts:313-317`) has no max length or control-char stripping.
  - `nutrition-proxy/src/server.ts:293,324` — calls uncached `client.getFood(foodId)` on every `POST /log` (2× latency and FatSecret quota).
  - `nutrition-proxy/src/server.ts:64-66` & `nutrition-proxy/src/fatsecret.ts:184` — `413` neither pre-checks `Content-Length` nor calls `req.destroy()`; upstream `response.text()` has no max-size cap.
  - `nutrition-proxy/src/index.ts:26-29` — `server.close()` waits indefinitely for HTTP keep-alive connections on `SIGINT`/`SIGTERM`.
- **Smallest correct fix:**
  1. Enforce `FOOD_ID_RE` on `POST /log` `food_id`/`serving_id`, strip control chars and cap `food_entry_name` at 150 chars.
  2. Add a 5-minute in-memory LRU cache (max 500 foods) around `client.getFood(foodId)` inside the proxy.
  3. Pre-check `Content-Length > MAX_BODY_BYTES`, cap upstream body reads at 1 MB, and call `server.closeAllConnections()` after a 5 s shutdown grace period.

---

### Nits

---

#### F-14 [Nit] — UI Race Conditions, Duplicate Search Requests, Visual Polish & Test Gaps
*Audit discovery.*

- **Severity:** `nit`
- **Blast radius:** **UX / Quota waste / Maintenance**.
- **Evidence:**
  - `src/screens/NutritionTab.tsx:166-182,406` — `onSubmitEditing` fires `runSearch` without cancelling the pending 350 ms debounce timer (2 identical `/search` requests back-to-back).
  - `src/services/fatsecret/client.ts:71-76,439-454` & `NutritionTab.tsx:87-182` — `getDiary`/`searchFoods` accept no external `AbortSignal`, and unmount does not bump `diaryReqIdRef`/`searchReqIdRef` (late `setState` on unmount).
  - `App.tsx:410` — `{currentTab === 'nutrition' && <NutritionTab />}` unmounts the screen on every tab switch, wiping search state and forcing a full reload.
  - `src/screens/NutritionTab.tsx:313-381,545-558` — pull-to-refresh error keeps stale totals on top while hiding loaded meals below.
  - `src/screens/NutritionTab.tsx:332-360,667-674` — macro bar `gap: 2` + percentage widths summing to `100%` clips the Fat segment by 4 px.
  - `src/screens/NutritionTab.tsx:184-191` — uses `.toLowerCase()` instead of `.toLocaleLowerCase('tr-TR')` for alias-hint comparison.
  - `nutrition-proxy/test/` — no `fatsecret.test.ts` or `config.test.ts`; `tools/nutrition-spike/evaluator.mjs:270,295,317-321` has unreachable `NO_KCAL` / `else if` branches and `tools/nutrition-spike/fatsecret.mjs:185-191` coerces `""` to `0`.
- **Smallest correct fix:** Cancel the debounce timer ref inside `onSubmitEditing`, pass `AbortSignal` through `client.ts` and abort in `useEffect` cleanup, show an inline warning banner when refresh fails with cached `diary` present, switch macro bar segments to `flex`, and add proxy unit tests for `fatsecret.ts` error mapping, `roundUnits` underflow, and `Idempotency-Key` replay.

---

## One-Page Checklist: What Must Be True Before the First Write Ships

Every box below must be **verified with an automated test or live staging check** before flipping the mobile app from read-only to write-enabled:

### 1. Security & Transport
- [ ] **Proxy auth enforced:** All endpoints except `GET /health` reject missing/invalid `Authorization: Bearer <PROXY_API_KEY>` with `401` (constant-time compare).
- [ ] **No open wildcard / cleartext prod:** Wildcard CORS `*` removed; proxy bound behind HTTPS (`EXPO_PUBLIC_FATSECRET_PROXY_URL` validated as `https://` in release builds); `http://localhost:8787` never used in release APKs.
- [ ] **No secret leaks:** `redactSecrets` verified against raw and RFC 3986 percent-encoded credentials in both error responses and proxy logs.

### 2. Unit Math, Serving Safety & Rounding
- [ ] **Gram vs count invariant enforced server-side:** `POST /log` with `grams` converts via authoritative `food.get.v2` metadata (`"100 g"` + `200 g` → `number_of_units=200`, `"1 cup" (80 g)` + `120 g` → `1.5`); raw `number_of_units` rejected on gram-based servings unless explicit unit mode matches.
- [ ] **Edge cases covered:** `"100 g"` in `measurement_description`, `"100 g (cooked)"`, `ml` servings, and oz-without-metric all covered by unit tests; non-convertible count servings disable gram input in UI rather than throwing or guessing.
- [ ] **Zero-underflow & formatting guarded:** Converted `number_of_units <= 0` rejected with `400 UNIT_UNDERFLOW` (never sent as `0`); outgoing `number_of_units` bounded `[0.001, 10_000]` and formatted without scientific notation (`"1e-7"` impossible).

### 3. Idempotency, Partial Failure & Reconciliation
- [ ] **Idempotent `POST /log`:** Client generates a UUIDv4 `Idempotency-Key` per logical item; proxy persists key → response for ≥ 24 h and replays `201` on retries without calling `food_entry.create` twice.
- [ ] **Timeouts ordered correctly:** Proxy per-call timeout (`10 s`, covering `response.text()`) × 2 + overhead < mobile client write timeout (`28 s`).
- [ ] **Undo & per-item failure recovery:** `DELETE /diary/:entryId` (`food_entry.delete`) works end-to-end; multi-item logging tracks per-item `committed | failed | unknown` states with "Retry failed only" and "Undo committed".
- [ ] **Post-write truth & split-failure UX:** After `201`, UI marks entry saved and re-reads `GET /diary`; if re-read fails, UI shows "Saved — refresh failed" (never "Retry log").
- [ ] **FatSecret app reconciliation:** `NutritionTab` refreshes on `AppState` foreground and checks a fresh `GET /diary` before writing, warning on same-meal/same-food duplicates.

### 4. Dates, Search Gating & Error Mapping
- [ ] **Local-day truth across midnight:** Both `23:30` and `00:05` `Europe/Istanbul` writes land on the exact intended calendar day even if the tab stayed open past midnight; `FATSECRET_TIMEZONE` validated at boot.
- [ ] **Turkish search & auto-select gate:** Single unified Turkish alias table (including `piliç`, `tavuk göğsü` folded & accented) strips quantities; no food is ever auto-logged without passing content-word + kcal-density checks (or explicit user confirmation showing `kcal / 100 g`).
- [ ] **Actionable HTTP error codes:** Proxy maps FatSecret auth/OAuth (`401`), rate-limit (`429`), validation (`400`), missing food (`404`), and upstream outage (`502`/`504`) distinctly; client preserves `error.code`/`upstreamCode` and never auto-retries `4xx`.
- [ ] **Contract alignment:** `docs/fatsecret-proxy.md`, `nutrition-proxy/src/types.ts`, and `src/services/fatsecret/types.ts` agree 100% on route paths, field names, and error envelopes — verified by one live round-trip test (`POST /log` → `GET /diary` → verify grams & kcal → `DELETE /diary/:entryId`).
