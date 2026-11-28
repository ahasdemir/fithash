# FitHash Nutrition UX & Data-Integrity Review

> **Scope:** Product design (one-handed 390px mobile ergonomics, feedback, clarity, spacing/typography, dead ends) and data-integrity audit of `src/screens/NutritionTab.tsx`, `src/components/DiaryEntryRow.tsx`, `src/components/DetailedNutritionModal.tsx`, `src/components/FoodLogComposer.tsx`, `src/components/FoodLogConfirmModal.tsx`, supporting nutrition components, settings integration, and the `src/services/fatsecret/*` service layer.

---

## Severity Legend
- **`blocker`**: Causes wrong nutritional math / data corruption, silent write/duplicate bugs, or blocks a core daily nutrition task.
- **`should-fix`**: Causes frequent user confusion, invisible feedback, accidental taps one-handed, or misleading numbers.
- **`polish`**: Visual, ergonomic, or consistency friction that degrades craft without breaking workflows.

---

## Blockers

### 1. "Dünün Aynısı" and Recent Foods corrupt gram quantities for non-1g servings (up to 100× under-log bug)
- **Severity:** `blocker`
- **Location:** `src/services/fatsecret/resolver.ts:660-725` (`buildConfirmItemsFromDiaryEntries`), `src/services/fatsecret/recentFoods.ts:34-43` (`formatEntryAmountLabel`)
- **What the user experiences:**
  - FatSecret diary entries store `numberOfUnits` relative to the serving definition—not always in raw grams. For a `"100 g"` serving (where `metricAmount = 100`, `numberOfUnits = 1`), logging 150 g stores `numberOfUnits = 1.5` with `servingDescription = "100 g"` (or `"150 g"`). For `"1 bar (45 g)"`, logging 2 bars stores `numberOfUnits = 2`.
  - Both `buildConfirmItemsFromDiaryEntries` (`resolver.ts:666-690`) and `formatEntryAmountLabel` (`recentFoods.ts:34-43`) test whether `servingDescription` contains a gram/ml token and then treat raw `entry.numberOfUnits` directly as `grams` (`grams: units` / `` `${numStr} g` ``).
  - **Result 1 (Copy Yesterday):** Tapping *"Dünün aynısı"* opens `FoodLogConfirmModal` showing **`1.5 g`** of chicken breast (or **`2 g`** of a protein bar) at `248 kcal`. When the user taps **Kaydet**, `buildLogFoodRequest` sends `grams: 1.5` → `gramToUnits(1.5, 100g_serving) = 0.015` → **FatSecret logs 2.5 kcal instead of 248 kcal (a 100× under-log)**.
  - **Result 2 (Missing `servingId`):** `resolver.ts:672` fabricates `servingId: entry.servingId ?? 'default'`, which FatSecret rejects with HTTP 400 when `entry.servingId` is absent.
  - **Result 3 (Recent Foods chips):** `formatEntryAmountLabel` renders `Tavuk Göğsü · 1.5 g` and prefills `1.5 g Tavuk Göğsü` into the composer instead of `150 g`.
- **Concrete change:**
  1. Hydrate authoritative serving definitions from `store.getFood(entry.foodId)` (already permanently cached in AsyncStorage after first use) when deriving gram amounts in both `buildConfirmItemsFromDiaryEntries` and `formatEntryAmountLabel`, computing `totalGrams = entry.numberOfUnits * gramsPerUnit` (matching `deriveEntryEditModel` in `entryActions.ts`).
  2. When `entry.servingId` is missing and cannot be hydrated from cache, fall back to resolving by food name or explicitly mark the item `needs_review` instead of sending fabricated `servingId: 'default'`.
  3. If serving metadata is unavailable offline, extract the total gram amount from leading `"150 g"` only when `numberOfUnits === 1` or parse `metricAmount * numberOfUnits` instead of equating `numberOfUnits` to grams.

---

### 2. Offline queue replay compares raw `grams`/`ml` against FatSecret `numberOfUnits`, disabling duplicate protection
- **Severity:** `blocker`
- **Location:** `src/services/fatsecret/logQueue.ts:624-634` (`flushOfflineResolvedQueue`)
- **What the user experiences:**
  - When the user queues a meal offline and reconnects, `flushOfflineResolvedQueue` runs the 5% duplicate check before writing each item:
    ```ts
    const units =
      queuedItem.request.grams ??
      queuedItem.request.ml ??
      queuedItem.request.numberOfUnits ??
      0;
    ```
  - For any non-1g-base serving (e.g., `"100 g"`, `"1 cup (240 ml)"`, `"1 slice (35 g)"`), `queuedItem.request.grams` is `150` while FatSecret's `dayDiary.entries[i].numberOfUnits` is `1.5`. Comparing `150` against `1.5` fails the 5% tolerance check every single time.
  - If an item was already written before a timeout or logged from another device, the offline flush silently **double-logs** the meal.
- **Concrete change:**
  - Store `expectedUnits: number` (computed once via `computeItemExpectedUnits(item)`) on `QueuedResolvedPayload` at enqueue time in `confirmFlow.ts`, and pass `queuedItem.expectedUnits` to `findDuplicateEntry` in `flushOfflineResolvedQueue`. (Keep `request.numberOfUnits` as fallback only when `expectedUnits` is absent on legacy queued records.)

---

### 3. Hardcoded `1600 kcal` target and unreachable `bodyWeightKg` setting cause misleading health feedback and hide daily remaining budget
- **Severity:** `blocker`
- **Location:** `App.tsx:425-429`, `src/screens/NutritionTab.tsx:277,1699-1775`, `src/services/fatsecret/analytics.ts:32`, `src/services/settings.ts:14-25`, `src/screens/SettingsModal.tsx`
- **What the user experiences:**
  - `App.tsx:425-429` renders `<NutritionTab onOpenNutritionSettings={...} />` without passing `dailyKcalTarget` or `bodyWeightKg`. `NutritionTab.tsx:277` falls back to `DEFAULT_DAILY_KCAL_TARGET = 1600` (`analytics.ts:32`).
  - `AppSettings` (`settings.ts:14-25`) has **no `dailyKcalTarget` or `dailyProteinTargetG` fields**, and although `bodyWeightKg?: number` exists in the TypeScript type, **`SettingsModal.tsx` has zero UI input to set `bodyWeightKg`**.
  - Consequences:
    1. Today's summary card (`NutritionTab.tsx:1699-1775`) shows only raw consumed calories (`1.420 kcal`) with **no target, no remaining calories, and no protein goal**—forcing mental math every time the user opens the tab.
    2. Both the 14-day analytics card (`NutritionTab.tsx:1340-1365`) and `DetailedNutritionModal` (`CalorieBars30dCard`) judge a strength-training user against a hardcoded `1600 ± 150 kcal` band, painting normal 2,400–3,000 kcal training intakes bright red/rose (`+1100 kcal`).
    3. The `ProteinPerKgCard` (`DetailedNutritionModal.tsx:1395-1402`) and `<1.2 g/kg` low-protein warning (`NutritionTab.tsx:1428-1435`) are effectively **unreachable dead features** for every user.
- **Concrete change:**
  1. Add `dailyKcalTarget?: number` and `dailyProteinTargetG?: number` to `AppSettings` (`src/services/settings.ts`) and add a compact **"Beslenme Hedefleri & Vücut Ağırlığı"** card to `SettingsModal.tsx` (Kalori hedefi, Protein hedefi, Vücut ağırlığı kg).
  2. Read those settings in `App.tsx` (or via a shared hook) and pass them to `NutritionTab`, `HomeTab`, and `AnalyticsTab`.
  3. On Today's summary card, show `1.420 / 2.200 kcal · 780 kcal kaldı` plus a target progress bar and protein target progress. If the user has not set a calorie target yet, show a subtle `"Hedef belirle"` link instead of silently judging them against `1600 kcal`.

---

### 4. No date navigation in `NutritionTab` — users cannot view, edit, or backfill yesterday or past days
- **Severity:** `blocker`
- **Location:** `src/screens/NutritionTab.tsx:287-288,1625-1635`, `App.tsx:425-429`
- **What the user experiences:**
  - `NutritionTab` accepts an optional `date` prop (`targetDate = date ?? todayDate`), but `App.tsx` never passes one and `NutritionTab`'s header (`1625-1635`) renders static text (`Bugün · 2026-11-29`) with **zero** previous/next day buttons or calendar picker.
  - A user who forgot to log last night's dinner, noticed a wrong gram entry from yesterday, or wants to review Tuesday's macros has **no way in the entire app** to reach yesterday's diary—even though `nutritionStore.getDay(date)` and `FoodLogConfirmModal` already support arbitrary `YYYY-MM-DD` dates.
- **Concrete change:**
  - Add local `selectedDate` state initialized to `todayDate` (resetting smoothly when midnight crosses if viewing today) and render a compact one-handed date stepper in the header: `‹  Bugün · 29 Kas  ›` (disabling `›` on today, with a quick `"Bugüne dön"` pill when viewing a past day). Ensure `FoodLogComposer` clearly indicates the active date when logging to a past day (`Dün · Akşam Yemeği` chip).

---

### 5. Stale-cache refresh errors are silently swallowed, making the compact offline retry banner unreachable dead code
- **Severity:** `blocker`
- **Location:** `src/screens/NutritionTab.tsx:644-656,1811-1832`
- **What the user experiences:**
  - When `loadDiary` fails (e.g., OAuth token expired, rate-limited, or network offline) and cached diary data exists for today, lines `649-652` explicitly execute:
    ```ts
    setIsShowingCachedDiary(true);
    setDiaryError(null);
    ```
  - Later in JSX (`NutritionTab.tsx:1811`), the compact offline notice with the **`Yenile`** retry button is gated on `{isShowingCachedDiary && diaryError ? (...) : null}`. Because `diaryError` was cleared to `null`, **that banner can never render**.
  - On top of that, if `store.getDay` returns `{ stale: true, error }` (non-throwing stale fallback at `store.ts:518-524`), `NutritionTab.tsx:635` sets `setIsShowingCachedDiary(result.stale)` and `setDiaryError(null)` too—discarding `result.error` completely!
  - All the user sees is a tiny, non-tappable `çevrimdışı veri` badge in the top-right header with no explanation (could be an expired 401 session!) and no retry button.
- **Concrete change:**
  1. Preserve `const copy = mapFatSecretErrorToTurkish(err ?? result.error)` in a separate `staleErrorMessage` (or keep `diaryError` populated when `isShowingCachedDiary` is true, and gate the full-screen unverified error card on `!diary || diary.verificationStatus === 'unverified'`).
  2. If the underlying error is an auth failure (`copy.isAuthError`), surface an explicit `"Oturum süresi doldu · Yeniden bağlan"` action button to `onOpenNutritionSettings` instead of pretending the user is merely offline.
  3. Make the top-right `çevrimdışı veri` pill tappable to trigger `loadDiary('refresh')`.

---

## Should-Fix

### 6. Inline confirmation toast (`statusToast`) scrolls off-screen, and floating `undoSnackbar` ignores safe-area bottom inset
- **Severity:** `should-fix`
- **Location:** `src/screens/NutritionTab.tsx:1680-1695` (`statusToast`), `src/screens/NutritionTab.tsx:1938` (`undoSnackbarWrap`)
- **What the user experiences:**
  - `statusToast` (`"... güncellendi (200 g)"`, `"Kayıt geri alındı"`, `"İnternet yok — 3 öğe sıraya alındı"`) is rendered as an inline `<View>` at the **very top of `ScrollView`** (above the Daily Summary Card).
  - When a user scrolls down to edit an entry in *Akşam Yemeği* or *Ara Öğün*, tapping **Kaydet** closes `EditFoodEntryModal` and displays the confirmation toast **500px above the visible viewport**—the user sees zero feedback that their edit succeeded.
  - Meanwhile, `undoSnackbarWrap` (`NutritionTab.tsx:1938`) floats at hardcoded `{ bottom: 84 }` without accounting for `insets.bottom`, creating an inconsistent two-toast system where undo floats at the bottom while confirmations live scrolled off at the top.
- **Concrete change:**
  - Promote `statusToast` to a floating overlay positioned identically above the bottom nav bar using `bottom: 76 + insets.bottom` (sharing a single bottom toast slot with `undoSnackbar`, with `undoSnackbar` taking priority when active).

---

### 7. Overloaded triple-delete affordance in `DiaryEntryRow` risks accidental taps while scrolling one-handed and cramps 390px rows
- **Severity:** `should-fix`
- **Location:** `src/components/DiaryEntryRow.tsx:167-250`, `src/screens/NutritionTab.tsx:1807`
- **What the user experiences:**
  - Every diary entry row currently exposes **three simultaneous delete triggers**: (1) an always-visible `44×44` red-tinted trash button pinned to the right edge (`DiaryEntryRow.tsx:249`), (2) swipe-left-to-delete revealing a *second* trash button (`142-157`), and (3) `380ms` long-press (`168-170`).
  - On a 390px screen, right-handed users scroll vertically with their thumb directly over the right edge—where the always-visible trash button sits—leading to accidental delete confirmation popups mid-scroll.
  - The permanent `44px` trailing button + gap also steals horizontal width from `entryName`, `brandChip`, and `entryMacros`, causing Turkish food names (e.g., `"Sek Light Kaymaksız Yoğurt"`) to truncate aggressively to 10–12 characters.
  - Because the controls are noisy, `NutritionTab.tsx:1807` compensates with an instructional crutch (`Düzenle: dokun · Sil: çöp simgesi / kaydır`) on every visit.
- **Concrete change:**
  - Remove the always-visible trailing trash button from `DiaryEntryRow`. Keep **tap row → Edit sheet** (add a clearly styled **"Kaydı Sil"** destructive button at the bottom of `EditFoodEntryModal` so delete is always discoverable with zero gesture knowledge) plus **swipe-left → Sil** for power users. Remove the verbose hint text at `NutritionTab.tsx:1807` and give the reclaimed 44px width back to food names and macros.

---

### 8. `FoodLogComposer` causes a 58px layout jump, assumes intermittent fasting by default, and has undersized touch targets
- **Severity:** `should-fix`
- **Location:** `src/components/FoodLogComposer.tsx:74-156,195-205`, `src/services/fatsecret/date.ts:154-160`
- **What the user experiences:**
  1. **Layout jump:** The primary **`Çözümle`** CTA (`FoodLogComposer.tsx:140-159`) does not mount until `trimmed.length >= 2`. As soon as the user types 2 letters, everything below the composer jumps downward by ~58px.
  2. **Silent breakfast skip:** `getDefaultMealForLocalTime()` (`date.ts:154-160`) defaults **all hours before 15:00** to `'Lunch'` (`Öğle`), and `FoodLogComposer.tsx:76` pushes `Kahvaltı` to the **4th slot** with dimmed `opacity: 0.72` (`mealPillQuiet`). Anyone logging eggs and oats at 08:30 AM will accidentally log breakfast under *Öğle Yemeği* unless they notice and override the pill every morning.
  3. **Tight 36px meal pills:** `mealPill` has `height: 36` (`FoodLogComposer.tsx:198`) with only `hitSlop: { left: 2, right: 2 }` across 4 equal `flex: 1` columns on 390px (~77px wide each), risking truncation on `"Ara Öğün"` / `"Kahvaltı"` at larger system font scales and falling below the 44px touch-target minimum.
  4. **`multiline` + `blurOnSubmit` conflict:** `FoodLogComposer.tsx:111-116` sets both `multiline` and `blurOnSubmit` + `returnKeyType="done"`, which behaves inconsistently across Android keyboards (often inserting a newline instead of submitting or dismissing keyboard without submitting).
- **Concrete change:**
  1. Keep the **`Çözümle`** button permanently mounted in a disabled muted state when `trimmed.length < 2` (or place a compact inline send/resolve icon button inside the right edge of the input box) to eliminate layout jumps.
  2. Default meal selection honestly by clock hour: `05:00–10:59 → Breakfast`, `11:00–16:59 → Lunch`, `17:00–21:59 → Dinner`, `22:00–04:59 → Other`, and order pills chronologically (`Kahvaltı | Öğle | Akşam | Ara`) without dimming `Kahvaltı` (or learn the user's habitual first-meal window from cached diary entries rather than hardcoding an IF assumption).
  3. Increase `mealPill` height to `40–42px` with `paddingHorizontal: 4` and shorten `"Ara Öğün"` to `"Ara"` inside the pill (keeping `"Ara Öğün"` in accessibilityLabel and headers) so all 4 pills breathe cleanly on 390px.

---

### 9. Unit & number misread hazards across Confirm Modal, Candidate Chips, and Detailed Analytics
- **Severity:** `should-fix`
- **Location:**
  - `src/components/FoodLogConfirmModal.tsx:523` (duplicate banner)
  - `src/components/FoodCandidateChips.tsx:66-79` (candidate chip kcal & accessibility)
  - `src/components/FoodLogItemRow.tsx:79-89,444` (ml conversion hint & a11y label)
  - `src/components/DetailedNutritionModal.tsx:359-374,545-560` (chart labels)
  - `src/services/fatsecret/detailedAnalytics.ts:1215-1219` (`buildTopFoods30d`)
- **What the user experiences:**
  1. **Liquid `ml` labeled as `g`:** In `FoodLogConfirmModal.tsx:523`, the duplicate warning formats amount as `first.inputMode === 'count' ? '${first.count}' : '${Math.round(first.grams)} g'`. Because ml-only liquids use `inputMode: 'grams'` internally, `"250 ml Ayran"` displays as **`"Ayran (250 g)"`**. Similarly, `FoodLogItemRow.tsx:444` hardcodes `accessibilityLabel` as `${isWeightMode ? 'gram' : 'adet'}` even for `ml` or `dilim`.
  2. **Missing ml conversion hint:** `FoodLogItemRow.tsx:79-89` calls `gramToUnits` whenever `isWeightMode && !isGramBasedServing(candidate.serving)`, ignoring `mlToUnits` for ml-based servings and silently swallowing the thrown error.
  3. **Serving-less calories on candidate chips:** In `FoodCandidateChips.tsx:66-70`, when `kcalPer100g === null`, `kcalText` renders `"140 kcal"` with **no serving size** (`140 kcal` per what? 1 egg? 1 cup? 1 pack?), while line `79` tells screen readers `"100 gramda 140 kalori"`—actively false!
  4. **Single-day vs. 7-day average mismatch on `MacroArea30dCard`:** The card header (`DetailedNutritionModal.tsx:465-485`) displays the **7-day rolling average** P/K/Y split (`7g ort.`), while the right-edge direct labels (`545-560`) display the **last logged single day's** P/K/Y split without labeling them `"son gün"`. Seeing `P %34 · K %41 · Y %25` at the top and `P %28 / K %52 / Y %20` on the right of the same chart looks like a math bug.
  5. **Right-edge SVG label overlap on `CalorieBars30dCard`:** Both `bandLabel` (`1600 ±150`) and `7g: XXXX` (`DetailedNutritionModal.tsx:359-374`) are right-aligned (`textAnchor="end"`) near `plotLeft + plotWidth - 4`. Whenever the 7-day rolling average is close to the target band—the exact goal state!—the two labels collide vertically.
  6. **Custom branded foods merged in Top 8 Foods:** `buildTopFoods30d` (`detailedAnalytics.ts:1215-1219`) keys strictly by `id:${foodId}`. Because local custom branded foods bind to a shared FatSecret generic `foodId` (e.g., *"Yayla Chia Tohumu"* bound to generic *"Chia Seeds"*), both foods—or two custom brands bound to the same generic—collapse into a single row under whichever name appeared first.
- **Concrete change:**
  1. Extract a single `formatConfirmItemAmount(item)` helper (respecting `ml` vs `g` vs `serving.measurementDescription`) and use it in `FoodLogConfirmModal.tsx:523` and `FoodLogItemRow.tsx:444`; branch `countConversionHint` on `candidate.isMlBased && !candidate.supportsGrams ? mlToUnits : gramToUnits`.
  2. In `FoodCandidateChips.tsx:66-79`, render `` `${Math.round(cand.serving.calories)} kcal / ${cand.serving.description}` `` when `kcalPer100g === null`, and fix the `accessibilityLabel` accordingly.
  3. In `MacroArea30dCard`, either compute right-edge labels from `currentSplit` or add a tiny `"Son gün"` sub-caption above the right column; in `CalorieBars30dCard`, left-align `bandLabel` at `plotLeft + 4` (`textAnchor="start"`) so it never collides with the right-aligned `7g:` terminal label.
  4. In `detailedAnalytics.ts:1215-1219`, key Top Foods by `foodId ? `id:${foodId}:${cleanName.toLocaleLowerCase('tr-TR')}` : ...` (matching `recentFoods.ts:154`).

---

### 10. Concurrent AsyncStorage race & misleading meal label in `FoodLogQueueBanner`, plus offline edit save dead-end
- **Severity:** `should-fix`
- **Location:** `src/components/FoodLogQueueBanner.tsx:45-47,69-71,94-99`, `src/services/fatsecret/logQueue.ts:154-169`, `src/components/EditFoodEntryModal.tsx:148-153`, `src/services/fatsecret/entryActions.ts:346-352`
- **What the user experiences:**
  1. **Lost deletes on multi-batch offline queue:** Tapping **Sil** on `FoodLogQueueBanner` (`94-99`) calls `resolvedBatches.forEach(b => onDeleteRecord(b.id))`. Each call invokes `removeOfflineQueueRecord` (`logQueue.ts:154-169`), which performs an unserialized `AsyncStorage.getItem` → `filter` → `AsyncStorage.setItem`. With ≥2 queued batches, concurrent writes overwrite each other and leave phantom batches behind.
  2. **Wrong meal attribution:** `FoodLogQueueBanner.tsx:45-47,69-71` prints `"Bağlantı gelince Öğle Yemeği olarak otomatik gönderilecek"` using `resolvedBatches[0].meal` even when queued items span both *Öğle* and *Akşam* (or multiple dates).
  3. **Edit save dead-end offline:** When editing an older diary entry whose `entry.servingId` is missing and `store.getFood` fails offline, `buildSyntheticServingFromEntry` produces `servingId: ''`. `EditFoodEntryModal.tsx:148-153` still enables **`Kaydet`** (`canSave === true`), lets the user tap save, and only then crashes into `'Porsiyon kimliği bulunamadı.'` (`entryActions.ts:349`).
- **Concrete change:**
  1. Add `removeOfflineQueueRecords(recordIds: readonly string[])` in `logQueue.ts` performing a single atomic read-filter-write, and call it once from `FoodLogQueueBanner`.
  2. When `resolvedBatches` contain >1 distinct meal, render `"Bağlantı gelince ilgili öğünlere otomatik gönderilecek"`.
  3. In `EditFoodEntryModal`, disable `canSave` when `!model.serving.servingId` and display an inline notice (`"Bu kaydı düzenlemek için internet bağlantısı gerekiyor"`).

---

### 11. `RecentFoodsRow` tap requires 2+ extra taps vs. "Dünün aynısı", and `+ Ekle` jumps scroll back to top
- **Severity:** `should-fix`
- **Location:** `src/screens/NutritionTab.tsx:1010-1018,1071-1081,1585-1595`
- **What the user experiences:**
  - Tapping `"Dünün aynısı"` opens `FoodLogConfirmModal` directly for instant confirmation. By contrast, tapping a `RecentFoodsRow` chip (`NutritionTab.tsx:1010-1018`) only appends text to the composer, scrolls to `y: 0`, and pops the keyboard—forcing the user to tap **Çözümle** and wait for a full remote FatSecret search round-trip even though we already know the exact `foodId`, `servingId`, and last amount! (Notice `types.ts:323-336` even has `lastUnits` and `autoFocusAmount` comments anticipating 1-tap confirm, yet `recentFoods.ts` and `NutritionTab.tsx` never wired it.)
  - Similarly, tapping **`+ Ekle`** on a meal card (`NutritionTab.tsx:1585-1595`) yanks the viewport all the way back to `y: 0` (`scrollTo({ y: 0 })`), disconnecting the user from the meal card they were inspecting.
  - Furthermore, `nonEmptyMeals` (`NutritionTab.tsx:1079-1081`) hides empty meals completely, so users cannot see whether they skipped *Öğle* vs. haven't logged it yet without checking the composer pills.
- **Concrete change:**
  - Add a **direct 1-tap confirm** path for `RecentFoodsRow` when the food's `foodId` is cached in `store.getFood` (opening `FoodLogConfirmModal` directly with `autoFocusAmount: true`, keeping a long-press or `+` secondary action to append into a multi-item draft).
  - Long-term (paired with the navigation redesign): open a focused bottom-sheet composer when tapping `+ Ekle` on a specific meal card so the user's scroll position never jumps.

---

### 12. Side effect inside React state updater in `FoodLogConfirmModal`
- **Severity:** `should-fix`
- **Location:** `src/components/FoodLogConfirmModal.tsx:433-444` (`handleRemoveItem`)
- **What the user experiences:**
  - `handleRemoveItem` calls `setTimeout(() => onDismiss(null), 0)` *inside* the `setItems(prev => ...)` updater callback. Under React 18/19 StrictMode or concurrent renders, updater functions can be invoked twice, firing duplicate `onDismiss` callbacks and racing with `resolveReqIdRef` or composer state resets.
- **Concrete change:**
  - Compute the next items array or trigger `onDismiss(null)` inside a `useEffect` watching `visibleItems.length === 0 && counts.writtenCount === 0 && phase === 'REVIEWING'`, keeping state updaters strictly pure.

---

## Polish

### 13. Redundant unverified-days warnings & silent hiding of `ProteinPerKgCard` in `DetailedNutritionModal`
- **Severity:** `polish`
- **Location:** `src/components/DetailedNutritionModal.tsx:1303-1310,1354-1370,1395-1402`
- **What the user experiences:**
  - Whenever any day in the 35-day window fails to verify, **two** identical amber warnings stack within 40px of each other: `offlineChip` in `topBar` (`1303-1310`) *and* `unverifiedBanner` directly below inside `ScrollView` (`1354-1370`), both printing `"35 günün X'i doğrulanamadı"`.
  - Meanwhile, when `bodyWeightKg` is not set, `ProteinPerKgCard` (`1395-1402`) vanishes silently with zero hint that the chart exists.
- **Concrete change:**
  - Remove the duplicate `unverifiedSummaryText` chip from `topBar` (keep only the single clear `unverifiedBanner` in the scroll content, plus `çevrimdışı veri` chip in `topBar` when offline).
  - When `bodyWeightKg` is absent, render a compact 1-row empty card (`"Protein / kg grafiği için Ayarlar'dan vücut ağırlığını gir"`) with a direct link to Settings.

---

### 14. Undersized touch targets, cramped 5-element confirm rows, and mount layout flicker
- **Severity:** `polish`
- **Location:**
  - `src/components/DetailedNutritionModal.tsx:66,1475-1484`
  - `src/components/FoodLogItemRow.tsx:321-380,455-470`
- **What the user experiences:**
  1. `DetailedNutritionModal` top-bar buttons (`iconBtn`, `1475`) are **`34×34px`** with **no `hitSlop`**, making close/refresh fiddly one-handed in the top-right corner.
  2. `DEFAULT_CHART_WIDTH = 296` (`DetailedNutritionModal.tsx:66`) renders narrow SVGs on frame 1 and visibly snaps wider to ~328px on `onLayout` on 390px devices.
  3. In `FoodLogItemRow.tsx:321-380`, `topLine` packs up to **5 siblings horizontally** (`icon` + `foodTitle` + `statusPill` + `kcalText` + `removeBtn`), truncating food titles on 390px phones; `removeBtn` is visually `28×28` and `Değiştir ▾` (`460-470`) is tiny `11px` muted text with no button outline or pill affordance.
  4. Charts in `DetailedNutritionModal` (30-day calorie bars, 5-week adherence cells at 14–20px) are non-interactive—tapping a suspicious spike bar or empty cell gives no date/calorie readout.
- **Concrete change:**
  1. Add `hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}` (or increase `iconBtn` to `40×40`) in `DetailedNutritionModal`, and initialize `chartWidth` from `Dimensions.get('window').width - 62` so SVGs render at exact width on frame 1.
  2. In `FoodLogItemRow`, move `kcalText` onto the middle macro line (or stack `statusPill` cleanly under the food title) so Turkish food names get full width, and style `Değiştir ▾` as a subtle bordered `28px`-tall pill (`12px` font).
  3. Add lightweight tap-to-inspect tooltips on `CalorieBars30dCard` bars and `AdherenceStrip5wCard` cells showing `date · kcal`.

---

## 5 Things FitHash's Nutrition Tab Does Better Than Competitor Apps (Do Not Regress)

Compared against **MacroFactor, Cronometer, MyFitnessPal, Strong, Hevy, Fitbod, and Alpha Progression**, FitHash already has five genuinely superior engineering & product decisions that future iterations **must preserve**:

1. **Multi-Item Free-Text Turkish Meal Composer with Confidence Gates & Inline Disambiguation (`parser.ts`, `searchNormalization.ts`, `searchEngine.ts`, `resolver.ts`, `FoodLogConfirmModal.tsx`)**
   - Logging `"150 g tavuk göğsü, 50 g makarna, 15 g sriracha"` in one shot—with Turkish diacritic/suffix normalization, brand-stripped fallback, cooked-vs-raw / dry-vs-cooked >25% density spread detection, and a single batch confirm sheet—beats the tedious one-food-at-a-time search loops in MyFitnessPal and Cronometer, and handles Turkish staples far better than MacroFactor's English-centric database.
2. **Honest "Unverified Day" Data Integrity Across Store & Analytics (`store.ts`, `client.ts`, `analytics.ts`, `detailedAnalytics.ts`)**
   - FitHash explicitly rejects FatSecret HTTP 200 silent-empty throttle responses (`isSilentEmptyDiaryPayload`), refuses to cache 0-entry or mid-day past snapshots as final truth, excludes unverified days *and* incomplete today from 7-day rolling averages, and distinguishes `verified_empty` vs. `unverified` (`?` cells on the 5-week adherence strip). Most commercial trackers silently average missed/failed days as `0 kcal` or poison rolling averages with today's breakfast.
3. **Strict FatSecret Serving-Unit Protection Against the 100× Gram Trap (`units.ts`, `confirmFlow.ts`, `client.ts`)**
   - Separating `isGramBasedServing`, `isMlBasedServing`, and `supportsGramConversion`—and enforcing server/client conversion via authoritative serving metadata instead of letting raw grams pass as `number_of_units`—prevents one of the most notorious FatSecret API bugs, while giving real-time macro previews in both confirm and edit flows.
4. **Honest Two-Tier Offline Queue with Zero Silent Auto-Logging (`logQueue.ts`, `FoodLogQueueBanner.tsx`)**
   - Distinguishing `resolved_batch` (already human-confirmed, safe to flush with UUIDv4 idempotency keys and diary reconciliation on ambiguous network timeouts) from `raw_draft` (never silently auto-resolved or auto-logged—always re-opened in the confirm sheet when online) is textbook distributed-systems UX rarely seen in consumer fitness apps.
5. **Safe 8-Second Server-Truth Undo for Single Deletes *and* Whole Confirm Sessions (`entryActions.ts`, `NutritionTab.tsx`)**
   - Unlike trackers that optimistically hide rows and silently lose sync on failure, FitHash keeps per-row mutation status (`siliniyor` / `silindi` / `hata`), supports safe in-place `food_entry.edit` with create-verify-delete fallback, re-reads authoritative `GET /diary` after every write, and gives an 8-second countdown undo for both single deletions and entire multi-item batch saves (`Tümünü geri al`).
