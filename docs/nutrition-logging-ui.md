# FitHash Nutrition Logging UI Specification

**Scope:** Design and interaction specification for adding free-text food logging to the `Beslenme` tab (`src/screens/NutritionTab.tsx`).  
**Status:** Design-only spec. Zero new npm dependencies; builds strictly on existing React Native primitives (`Modal`, `KeyboardAvoidingView`, `ScrollView`, `TextInput`), `AsyncStorage`, `react-native-safe-area-context`, `@expo/vector-icons`, and the existing `nutrition-proxy` HTTP endpoints (`GET /diary`, `GET /search`, `GET /food/:id`, `POST /log`).

---

## Design Principles & Grounding Constraints

Every decision in this spec derives from four hard constraints of FitHash and its user:

1. **FatSecret write contract (`food_id` + `serving_id` + `number_of_units`):** Each item is written via an individual `POST /log` call. For gram-based servings (`measurementDescription: "g"`, e.g. `"100 g"`), `number_of_units` **is grams** (`150` logs `150 g`; dividing by 100 causes a 100× under-log bug, enforced in `src/services/fatsecret/units.ts`). Count-based servings convert via `gramToUnits`. Because writes are per-item and FatSecret has no idempotency key, the UI must explicitly handle partial batch success and client-side duplicate detection.
2. **Weak Turkish search resolution:** FatSecret's index is predominantly English. Even with Turkish-to-English aliases (`src/constants/fatsecret.ts`), ambiguous terms regularly return wrong-but-plausible top hits: cooked vs. raw chicken breast differs by ~45% kcal/100 g (`165` vs `114`), dry vs. cooked pasta differs by ~175% (`360` vs `131`), and Turkish branded dairy (`İçim Yoğurt`, `Pınar Protein Süt`) often collapses to generic entries. Silent auto-logging is unacceptable; fast, scannable human verification on risky items is mandatory.
3. **Two-meal daily rhythm (~12:00–21:00, no breakfast):** Lunch (`Öğle Yemeği`) and dinner (`Akşam Yemeği`) are the primary buckets, with a late snack (`Ara Öğün`) common after 21:30. Breakfast (`Kahvaltı`) is rarely used and must never be the default target.
4. **Calm monochrome UI — at most one primary action per screen state:** FitHash uses a quiet Zinc/Paper palette (`src/theme/index.ts`) with crisp 1 px borders, tabular numerals, and a single high-contrast monochrome primary CTA (`colors.primary` / `colors.primaryText`). Every screen state below enforces **≤ 1 filled primary button** on screen at any time.

### Primary Action Budget by Screen State

| Screen / Sheet State | Primary Action (Filled `colors.primary`) | Secondary Actions (Outline / Ghost / Icon) |
| --- | --- | --- |
| Tab idle (composer empty) | *None* (composer input is the focal point) | `Dünün aynısı` chip, meal pills, per-meal `+ Ekle` |
| Tab typing (composer non-empty) | `Çözümle` (inline right of composer) | Clear `×`, meal pills |
| Tab diary load error | `Tekrar Dene` (inside error card) | Pull-to-refresh |
| Confirm sheet — reviewing (valid) | `Kaydet` (sticky footer) | Meal selector chip, gram edits, candidate chips, `×` remove, close |
| Confirm sheet — reviewing (unresolved item) | `Kaydet` *(disabled)* | Candidate chips, `Başka ara…`, `×` remove |
| Confirm sheet — duplicate warning | `Yalnızca yeni öğeleri kaydet (N)` *(or `Yine de kaydet`)* | Per-row `Atla` toggle, `Vazgeç` |
| Confirm sheet — partial failure | `Kalan N öğeyi tekrar dene` | `Şimdilik kapat` |
| Confirm sheet — proxy unreachable | `Tekrar dene` | `Sıraya al` / `Taslak olarak sakla`, close |

---

## 1. Entry Points

### 1.1 Inline Meal Composer in `Beslenme` Tab *(Primary — Ship in v1)*

Replaces the current read-only `Besin Ara` block directly below the `Günlük Toplam` summary card.

- **Why here:**
  - Keeps daily totals (`kcal`, `P`, `K`, `Y`) visible directly above the input while the user decides what and how much to eat.
  - Eliminates duplicate chrome—replaces an existing search box rather than adding a new widget.
  - Handles both multi-item free text (`150 g tavuk göğsü, 50 g makarna, 15 g sriracha`) and quick single-item entries (`200 g süzme yoğurt`) in one input.
- **Meal target strip:** Compact horizontal pill row inside the composer card, ordered by the user's frequency—**not** chronological `MEAL_ORDER`:
  - **`Öğle` · `Akşam` · `Ara Öğün` · `Kahvaltı`** (`Kahvaltı` sits trailing and visually quiet).
  - Auto-selected from local `Europe/Istanbul` time when the tab mounts or resumes on a new meal window:
    - `05:00–16:29` → **`Öğle`** (`Lunch`) — skips breakfast by default.
    - `16:30–21:29` → **`Akşam`** (`Dinner`).
    - `21:30–04:59` → **`Ara Öğün`** (`Other`).
  - Note on `00:00–04:59`: Date remains the local `Europe/Istanbul` calendar date shown in the subtitle (`Bugün · YYYY-MM-DD`) so FatSecret's `epochDay` never drifts silently.
- **Submit trigger:** When the input is empty, there is no primary CTA button. As soon as trimmed text length ≥ 2, a single compact monochrome `Çözümle` button appears (or keyboard `Gönder` / `Done` submits).

### 1.2 Per-Meal `+ Ekle` Ghost Action *(Contextual — Ship in v1)*

A quiet ghost button (`+ Ekle`, no fill, no border) on the right side of each existing meal card header (next to the `kcal` pill).

- **Why:** If the user is looking at their already-logged `Öğle Yemeği` card and remembers they forgot a sauce or yogurt, one tap switches the composer's meal pill to that meal, scrolls smoothly to the composer, and focuses the text input.

### 1.3 Floating Action Button (FAB) *(Explicitly Rejected)*

**Do not add a FAB.**

- **Why not:**
  1. `App.tsx` already renders a floating 5-tab segmented bar (`bottom: 14`, height `54 dp`) over a `132 dp` gradient fade (`bottomFade`). A FAB stacked above that bar creates a double-floating collision and obscures the right-aligned `kcal` / macro columns on meal rows.
  2. None of the other four tabs (`WorkoutTab`, `AnalyticsTab`, `HistoryTab`, `LibraryTab`) use a FAB.
  3. A permanently visible floating CTA violates the calm "≤ 1 primary action per screen state" principle.

### 1.4 Android Share Sheet (`ACTION_SEND`) *(Secondary — Deferred to v1.1)*

Users frequently jot meals in WhatsApp self-chat or Google Keep and want to share plain text straight into FitHash.

- **Why deferred from v1:** `android/app/src/main/AndroidManifest.xml` currently declares only `MAIN` and `VIEW` (`com.fithash.app://`), and `package.json` contains no inbound share-intent package (`expo-sharing` is outbound-only). Per the no-new-dependencies constraint, true `ACTION_SEND` (`text/plain`) belongs in a follow-up PR as a small native Intent handler in `MainActivity.kt` forwarding shared text to `com.fithash.app://nutrition/log?text=<encoded>`.
- **Behavior once enabled:** Routes straight to `Beslenme` and opens `FoodLogConfirmModal` in `PARSING_AND_RESOLVING` state with the time-defaulted meal. It **never** bypasses the confirm sheet or auto-writes to FatSecret.
- **v1 zero-dependency bridge:** Standard OS paste into the inline composer works immediately and supports newline-separated lists pasted from Notes/WhatsApp (newlines are treated identically to commas by the parser).

---

## 2. Parse → Confirm → Write State Machine

### 2.1 Session-Level States

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PARSING_AND_RESOLVING : Submit text / Share intent
    IDLE --> REVIEWING : Tap "Dünün aynısı" (pre-resolved)
    IDLE --> QUEUED_OFFLINE : Submit text while offline (save draft)

    PARSING_AND_RESOLVING --> REVIEWING : ≥1 item parsed & search returned
    PARSING_AND_RESOLVING --> PROXY_ERROR : Proxy timeout / 5xx / 401 / network error

    PROXY_ERROR --> PARSING_AND_RESOLVING : Tap "Tekrar dene"
    PROXY_ERROR --> QUEUED_OFFLINE : Tap "Taslak olarak sakla"
    PROXY_ERROR --> IDLE : Dismiss (composer text preserved)

    REVIEWING --> CHECKING_DUPLICATES : Tap "Kaydet" (all items valid)
    REVIEWING --> IDLE : Dismiss sheet (composer text preserved)

    CHECKING_DUPLICATES --> DUPLICATE_WARNING : ≥1 item matches today's meal
    CHECKING_DUPLICATES --> WRITING : No duplicates found

    DUPLICATE_WARNING --> WRITING : Confirm ("Yeni öğeleri kaydet" / "Yine de kaydet")
    DUPLICATE_WARNING --> REVIEWING : Tap "Vazgeç"

    WRITING --> COMMITTED : All items 201 Created
    WRITING --> PARTIAL_FAILURE : 1 ≤ written < total
    WRITING --> QUEUED_OFFLINE : 0 written + device offline
    WRITING --> PROXY_ERROR : 0 written + proxy unreachable / 5xx / 401

    PARTIAL_FAILURE --> WRITING : Tap "Kalan N öğeyi tekrar dene" (unwritten only)
    PARTIAL_FAILURE --> IDLE : Tap "Şimdilik kapat" (diary refreshes with written items)

    QUEUED_OFFLINE --> IDLE : Queue persisted; banner shown on tab
    COMMITTED --> IDLE : Diary refreshed; composer cleared; calm toast
```

### 2.2 Per-Item Sub-States

Each parsed clause in the confirm sheet owns an independent lifecycle:

| Sub-State | Entered When | Visual Treatment | Included in `POST /log`? |
| --- | --- | --- | --- |
| `resolving` | Search + `GET /food/:id` in flight | Skeleton shimmer row | No (wait) |
| `auto_accepted` | Passes all 6 confidence gates (below) | Compact row, subtle green dot, candidate chips collapsed | Yes |
| `needs_review` | Fails ≥ 1 confidence gate, but ≥ 1 candidate exists | Expanded row, 1 px amber border, reason pill, top candidate pre-selected, up to 3 candidate chips visible | Yes (after user scan/selection) |
| `unresolved` | 0 search candidates OR invalid/missing quantity after clear | Expanded row, 1 px rose border, `Eşleşme yok` badge + `Başka ara…` button | Blocks `Kaydet` until resolved or removed |
| `user_confirmed` | User tapped a candidate chip or picked from manual search | Compact row, green check, `Değiştir ▾` link | Yes |
| `skipped_duplicate` | User toggled `Atla` during `DUPLICATE_WARNING` | Muted strikethrough row, `Atlandı` pill | No |
| `writing` | Sequential `POST /log` currently in flight for this row | Inline `ActivityIndicator` replacing kcal | In progress |
| `written` | `POST /log` returned `201 Created` (`food_entry_id` stored) | Locked green `Kaydedildi` row; non-editable | Never re-sent |
| `failed` | `POST /log` failed (timeout, 4xx, 5xx) | Rose border, error reason line, still editable | Yes on retry |
| `removed` | User tapped `×` | Removed from list (undoable only by re-parsing) | No |

### 2.3 Parsing & Resolution Pipeline

1. **Clause splitting (synchronous, local):** Split free text on `,`, `;`, `\n`, `+`, or standalone ` ve ` (ignoring `ve` inside known phrases like `unlu veya ekmekli`). Trim empty clauses; cap at 12 items per submission.
2. **Clause parsing (synchronous, local):** Reuse the parser rules proven in `tools/nutrition-spike/parser.mjs`: extract weight (`g`, `gr`, `gram`, `kg`, `ml`, `lt`), count unit (`adet`, `dilim`, `porsiyon`, `kaşık`, `bardak`, `paket`, `kutu`), optional parenthetical weight `(100 g)`, Turkish brand detection (`KNOWN_BRANDS`), and cooking-state tokens (`pişmiş`, `haşlanmış`, `ızgara`, `fırın`, `tava`, `kızarmış`, `çiğ`, `kuru`).
3. **Alias + search + serving hydration (parallel across items, max 3 concurrent):**
   - Translate food clause via Turkish-to-English alias map (`DEFAULT_TURKISH_FOOD_ALIASES` + expanded spike aliases).
   - Call `GET /search?q=<resolved>&limit=5`.
   - Fetch `GET /food/:id` for the **top 3 unique candidates** (to obtain authoritative `servings[]`, `metricAmount`, `kcal/100g`, and gram-servings eligibility).
   - Derive each candidate's **cooked/raw/dry qualifier** from `name` + `description` + `kcal/100g` density band (e.g. chicken breast `< 130 kcal/100g` → `Çiğ`, `≥ 145 kcal/100g` → `Pişmiş`; pasta `> 280 kcal/100g` → `Kuru`, `< 180 kcal/100g` → `Pişmiş`).

### 2.4 The Decision Rule: `auto_accepted` vs `needs_review`

An item is marked **`auto_accepted`** if and only if it passes **every** gate below. Failing any single gate marks it **`needs_review`** with the highest-priority reason badge shown on the row.

| Gate | Rule to Pass (`auto_accepted`) | Failure Condition (`needs_review`) | Turkish Reason Badge |
| --- | --- | --- | --- |
| **1. Quantity & Unit Gate** | Explicit positive `g`/`ml` parsed, OR count unit cleanly maps to a serving via `gramToUnits`. | No weight/quantity in input (defaults to editable `100 g`), OR count unit has no matching serving on top hit. | `Miktarı doğrula` |
| **2. Branded vs. Generic Gate** | **If input names a brand** (e.g. `İçim`, `Pınar`, `Sütaş`, `Ülker`, `Eti`, `Aly`, `Popeyes`): top candidate has `foodType === 'Brand'` AND brand token matches.<br>**If input is generic:** top candidate is `Generic` (or `Brand` within ±15% kcal/100 g of best `Generic` candidate). | Branded input collapsed to a `Generic` food or wrong brand; OR generic input matched a `Brand` item diverging > 15% kcal/100 g. | `Marka eşleşmedi` |
| **3. Cooked / Raw / Dry State Gate** | Food is **not** in the high-variance staple list, **OR** user wrote an explicit state (`ızgara`, `haşlanmış`, `pişmiş`, `çiğ`, `kuru`), **OR** top 3 candidates agree within 25% kcal/100 g. | Food is a high-variance staple (chicken/turkey breast & thigh, beef/mince, rice, bulgur, pasta, lentils, chickpeas, potato) with **no** state written AND top 3 candidates span > 25% kcal/100 g (e.g. raw `114` vs cooked `165`). | `Pişmiş / çiğ?` *(or `Kuru / pişmiş?` for grains/pasta)* |
| **4. Kcal-Density Confidence Gate** | Top candidate has a computable `kcal/100g`, falls within the expected density band for its alias (when aliased), AND top 2 semantically matching candidates are within `≤ 20%` kcal/100 g. | Missing/unparseable `kcal/100g`, density outside alias plausibility band (e.g. yogurt > 180 kcal/100 g), OR candidate #1 vs #2 differ by `> 20%` kcal/100 g. | `Kalori farkı` |
| **5. Item Size / Impact Gate** | **Small-item fast-pass:** If `estimatedKcal ≤ 45` AND `grams ≤ 30` (condiments, sauces, spices like `15 g sriracha`), **override Gates 2–4 and auto-accept** (provided Gate 1 passed and a candidate exists).<br>**Large-item guard:** If `estimatedKcal ≥ 350` OR `grams ≥ 250`, require an alias/history hit and zero ambiguity.<br>**Typo guard:** Never auto-accept `> 1,200 kcal` or `> 1,000 g` on a single item. | Large item (`≥ 350 kcal` or `≥ 250 g`) matched via unaliased raw query; OR single item `> 1,200 kcal` / `> 1,000 g` (likely `1500 g` typo). | `Yüksek miktar` |
| **6. Personal History Fast-Track** | If the user has confirmed the exact `(normalizedClause → foodId, servingId)` mapping **≥ 2 times** in local history (`@fitness_nutrition_food_prefs_v1`), promote that candidate to slot #1 and **bypass Gates 2, 3, and 4** (still enforce Gate 1 and the > 1,200 kcal typo guard). | First or second time logging an ambiguous staple. | *(Promotes to `auto_accepted` automatically over time)* |

#### Walkthrough on the Canonical Example

Input: **`"150 g tavuk göğsü, 50 g makarna, 15 g sriracha"`** (first time logged):

1. **`150 g tavuk göğsü`** → Passes Gate 1 (`150 g`), Gate 2 (generic). Fails **Gate 3** (high-variance staple, no `pişmiş`/`çiğ` stated, candidates include `165` cooked and `114` raw → 45% delta) → **`needs_review`** (`Pişmiş / çiğ?`).
2. **`50 g makarna`** → Passes Gate 1 (`50 g`), Gate 2 (generic). Fails **Gate 3** (no `kuru`/`pişmiş` stated, candidates include `360` dry and `131` cooked → 175% delta) → **`needs_review`** (`Kuru / pişmiş?`).
3. **`15 g sriracha`** → Passes Gate 1 (`15 g`). Triggers **Gate 5 small-item fast-pass** (`~14 kcal ≤ 45`, `15 g ≤ 30`) → **`auto_accepted`**.

Result: User glances at two pre-expanded rows, verifies/taps chips in ~2 seconds, ignores the collapsed `15 g sriracha` row, and taps `Kaydet`. After confirming `Tavuk Göğsü (Pişmiş)` and `Makarna (Kuru)` twice, Gate 6 auto-accepts the entire meal on day 3.

---

## 3. Confirm Sheet Anatomy

Implemented as a bottom-anchored native `<Modal transparent animationType="slide">` with dimmed scrim `rgba(0, 0, 0, 0.65)`, `backgroundColor: colors.surface`, top radius `14 dp`, `1 px` top border (`colors.border`), and `maxHeight: '90%'`.

### 3.1 Structural Zones

1. **Drag Handle (`18 dp`):** Centered `36 × 4 dp` pill (`colors.borderDark`), `paddingTop: 8`, `paddingBottom: 6`.
2. **Sticky Header (`84 dp`, `borderBottomWidth: 1`, `colors.border`):**
   - **Row A (`36 dp`):**
     - Left: Tappable meal selector pill (`Öğle Yemeği · Bugün ▾`) using the meal's pastel icon badge from `MEAL_META`; tapping opens a compact inline 4-pill switcher (`Öğle | Akşam | Ara Öğün | Kahvaltı`).
     - Right: Sheet close button (`×`, `44 × 44 dp` touch target).
   - **Row B (`40 dp`, live running total):**
     - Left: Live sum **`442 kcal`** (`20 px`, `fontWeight: '800'`, `tabular-nums`, `colors.textPrimary`).
     - Right: Three compact macro pills matching `NutritionTab` pastel tokens—`P 53g` (`blueBg`/`blue`), `K 40g` (`amberBg`/`amber`), `Y 6g` (`roseBg`/`rose`).
     - Updates synchronously on every keystroke in any gram input, candidate chip tap, or item removal.
3. **Scrollable Item List (`ScrollView`, `keyboardShouldPersistTaps="handled"`, `paddingHorizontal: 14`, `gap: 8`):**
   - **One row per parsed item**, rendered in one of two vertical densities:
   - **Expanded Row (`needs_review` — `136 dp`):**
     - Container: `colors.surfaceElevated`, `1 px` border `colors.pastel.amber`, `borderRadius: 10`, `padding: 10`.
     - **Top line (`24 dp`):** Original Turkish clause (`tavuk göğsü`, `13 px`, `700`) + amber reason pill (`Pişmiş / çiğ?`, `10 px`, `amberBg`/`amber`) + right-aligned live item kcal (`248 kcal`, `tabular-nums`) + remove `×` (`hitSlop: 10`).
     - **Middle line (`38 dp`):** Inline editable gram field (`[ 150 ] g`, `width: 76 dp`, `height: 36 dp`, `colors.inputBg`, `borderColor: colors.borderDark`, `tabular-nums`, `selectTextOnFocus`) + selected food's resolved macro line (`P 46.5 · K 0 · Y 5.4`, `11 px`, `colors.textSecondary`). If count-based serving, shows muted helper `≈ 2 adet`.
     - **Bottom line — Candidate Chips (`52 dp`, horizontal `ScrollView` with `gap: 6`):** Up to **3 candidate chips** + a trailing ghost chip `Başka ara…`. Each candidate chip (`minWidth: 124 dp`, `height: 50 dp`, `borderRadius: 8`, `paddingHorizontal: 9`, `paddingVertical: 6`) shows:
       - Line 1: Short food title (truncated 1 line) + **qualifier pill**:
         - `Pişmiş` (`greenBg`/`green`), `Çiğ` (`roseBg`/`rose`), `Kuru` (`amberBg`/`amber`), or `Marka` (`cyanBg`/`cyan`, showing `brandName` when present).
       - Line 2: **`165 kcal/100g`** (`11 px`, `700`, `tabular-nums`) + **`P 31g`** (`10 px`, `colors.textMuted`, `tabular-nums`).
       - Selected state: `borderColor: colors.primary` (`1.5 px`) + small checkmark icon. Tapping any chip immediately confirms the row (`user_confirmed`) and recalculates the header total.
   - **Compact Row (`auto_accepted` / `user_confirmed` — `72 dp`):**
     - Container: `colors.surfaceElevated`, `1 px` border `colors.border`, `borderRadius: 10`, `padding: 10`.
     - **Top line (`22 dp`):** Green check icon (`colors.pastel.green`) + matched food name (1 line) + qualifier pill (`Sos` / `Pişmiş` / `Marka`) + right-aligned live kcal (`14 kcal`) + remove `×`.
     - **Bottom line (`36 dp`):** Inline editable gram field (`[ 15 ] g`, `height: 34 dp`) + condensed density summary (`93 kcal/100g`) + right-aligned `Değiştir ▾` text button (tapping expands the candidate chips inline to `136 dp`).
4. **Sticky Footer (`92 dp` including bottom safe area, `borderTopWidth: 1`, `colors.border`):**
   - Optional 1-line calm status caption (`16 dp`, `11 px`, `colors.textMuted`) above the button when `needs_review > 0`: `2 öğe kontrol bekliyor — pişmiş/çiğ seçimini gözden geçir`.
   - **Single Primary Action (`height: 48 dp`, `borderRadius: 8`, `backgroundColor: colors.primary`):**
     - Label: **`Kaydet`** (or **`Kaydet · 3 öğe`**).
     - Active whenever all non-removed items have a selected candidate and `grams > 0` (pre-selected #1 candidates allow a single scan-and-tap `Kaydet` without forcing redundant clicks).
     - Disabled (`opacity: 0.45`) only when ≥ 1 item is `unresolved` (no match or `grams <= 0`), changing label to `Eksik öğeyi tamamla`.

### 3.2 Above-the-Fold Guarantee for 3 Items (No Scrolling Required)

Measured against a standard compact Android viewport (`360 × 800 dp`, sheet `maxHeight: 90%` = **`720 dp`**):

| Zone | Height (`dp`) |
| --- | ---: |
| Drag handle + top padding | `18` |
| Sticky header (meal chip + running total + macro pills) | `84` |
| Item 1 (`needs_review`, expanded w/ candidate chips — `150 g tavuk göğsü`) | `136` |
| Gap | `8` |
| Item 2 (`needs_review`, expanded w/ candidate chips — `50 g makarna`) | `136` |
| Gap | `8` |
| Item 3 (`auto_accepted`, compact — `15 g sriracha`) | `72` |
| List bottom breathing room | `12` |
| Sticky footer (`16 dp` hint + `48 dp` `Kaydet` + `12 dp` pad + `16 dp` safe area) | `92` |
| **Total (2 review + 1 auto-accepted)** | **`566 dp`** |
| **Worst case (all 3 `needs_review`, expanded)** | **`630 dp`** |
| **Available sheet height on 800 dp screen** | **`720 dp`** |

**Everything visible without scrolling for 3 items:**
- Selected meal + date chip (`Öğle Yemeği · Bugün`)
- Live running total (`kcal`, `P`, `K`, `Y`)
- All 3 item rows with inline editable gram fields
- Candidate chips (`kcal/100g`, `P/100g`, cooked/raw/dry/brand qualifier) for every `needs_review` item (even if all 3 need review)
- The single sticky `Kaydet` button

Items 4+ scroll smoothly inside the item list while the running total header and `Kaydet` footer stay pinned.

---

## 4. Failure States & Exact Turkish Copy

All copy matches the direct, calm Turkish voice already used in `NutritionTab.tsx` (informal second person singular: *dene, ekle, kontrol et*). Never show raw English HTTP/stack messages to the user.

### 4.1 Partial Success (e.g., 2 of 3 Written)

- **Cause:** `POST /log` runs sequentially per item; items 1 and 2 return `201 Created`, item 3 fails (`TIMEOUT`, `502`, `429`, or `400`).
- **Behavior:**
  - Confirm sheet stays open.
  - Written items transition to locked `written` rows (`Kaydedildi` green badge, gram input & chips disabled, **never re-submitted**).
  - Failed item(s) remain editable with a rose border and specific reason.
  - Composer text is cleared for written items; if user taps `Şimdilik kapat`, `NutritionTab` refreshes immediately to display the 2 written entries and leaves only the failed clause in the composer input so nothing is lost.
- **Exact Turkish copy:**
  - Inline banner title: **`3 öğeden 2'si kaydedildi`**
  - Inline banner body: **`1 öğe FatSecret'a yazılamadı. Kaydedilenler günlüğüne eklendi; yalnızca kalan öğe tekrar denenecek.`**
  - Written row badge: **`Kaydedildi`**
  - Failed row badge: **`Yazılamadı · Bağlantı zaman aşımı`** *(variants: `Yazılamadı · Sunucu hatası`, `Yazılamadı · Geçersiz porsiyon`, `Yazılamadı · İstek sınırı`)*
  - Primary CTA: **`Kalan 1 öğeyi tekrar dene`**
  - Secondary action: **`Şimdilik kapat`**

### 4.2 Duplicate Detected

- **Cause:** Pre-write check finds an entry in today's `DiaryDay.meals[targetMeal]` (or local 10-minute write cache) with the same `foodId` AND gram count within `±10%`.
- **Behavior:**
  - Transitions confirm sheet to `DUPLICATE_WARNING` (inline amber banner inside the sheet—never a stacked `CustomAlertModal`).
  - Matching rows get an amber `Zaten kayıtlı` pill and a default-on `Atla` toggle (user can flip any row back to `Yine de ekle`).
- **Exact Turkish copy:**
  - Banner title: **`Benzer kayıt bugün zaten var`**
  - Banner body (1 duplicate, others new): **`Öğle Yemeği öğününde "Tavuk Göğsü (150 g)" zaten kayıtlı. İşaretli öğe atlanacak; istersen yine de ekleyebilirsin.`**
  - Banner body (all items duplicate): **`Bu öğeler Öğle Yemeği öğününde zaten kayıtlı görünüyor. Çift kayıt eklemek istiyor musun?`**
  - Row pill: **`Zaten kayıtlı`**
  - Row toggle labels: **`Atla`** / **`Yine de ekle`**
  - Primary CTA (when new items remain): **`Yalnızca yeni öğeleri kaydet (2)`**
  - Primary CTA (when all items are duplicates and user leaves them included): **`Yine de kaydet (2)`**
  - Secondary action: **`Vazgeç`**

### 4.3 Offline Queued

Two distinct cases—**never** auto-resolve and auto-write raw Turkish text silently in the background (doing so would silently log raw chicken as cooked).

- **Case A — Resolved items queued offline** (device loses network when tapping `Kaydet`; `foodId`, `servingId`, and `numberOfUnits` are already user-verified):
  - Persist to `AsyncStorage` key `@fitness_nutrition_log_queue_v1` with target `date` (`YYYY-MM-DD`), `meal`, and exact FatSecret write payloads.
  - Sheet closes cleanly; `FoodLogQueueBanner` appears on `NutritionTab` directly above `Bugünün Öğünleri`.
  - Auto-flushes sequentially when the tab mounts, app foregrounds, or user pulls-to-refresh. Duplicate check still runs before each queued write.
  - **Exact Turkish copy:**
    - Sheet toast on queue: **`İnternet yok — 3 öğe sıraya alındı`**
    - Tab banner title: **`Gönderilmeyi bekleyen 3 kayıt var`**
    - Tab banner subtitle: **`Bağlantı gelince Öğle Yemeği olarak otomatik gönderilecek.`**
    - Tab banner secondary action: **`Şimdi dene`** (plus subtle `Sil` inside expanded view)
- **Case B — Raw text saved as offline draft** (device is offline before `PARSING_AND_RESOLVING` can reach `/search`):
  - Persist raw string + target meal + local date to `@fitness_nutrition_log_queue_v1` as `kind: 'raw_draft'`.
  - When online, tapping the banner re-opens `FoodLogConfirmModal` at `PARSING_AND_RESOLVING` so the user verifies candidates before writing.
  - **Exact Turkish copy:**
    - Inline composer / sheet toast: **`İnternet yok — taslak olarak saklandı`**
    - Tab banner title: **`Çevrimdışı taslak bekliyor`**
    - Tab banner subtitle: **`"150 g tavuk göğsü, 50 g makarna…" · Bağlantı gelince onaylayıp kaydedebilirsin.`**
    - Tab banner secondary action: **`Onayla`** (online) / **`Düzenle`** (offline)

### 4.4 Proxy Unreachable (Online Device)

- **Cause:** `TIMEOUT`, `NETWORK_ERROR` to proxy host (`EXPO_PUBLIC_FATSECRET_PROXY_URL`), `HTTP_ERROR 502/504`, `401`, `429`, or `CONFIG_ERROR`.
- **Behavior:** Show calm inline error state inside the confirm sheet (or below composer if triggered during resolve). **Always preserve the user's raw input text.**
- **Exact Turkish copy:**
  - **Unreachable / Timeout / `502` / `504`:**
    - Title: **`FatSecret sunucusuna ulaşılamadı`**
    - Body: **`Proxy şu an yanıt vermiyor. Biraz sonra tekrar dene; yazdıkların silinmedi.`**
    - Primary CTA: **`Tekrar dene`**
    - Secondary action: **`Sıraya al`** *(if already resolved)* or **`Taslak olarak sakla`** *(if unresolved)*
  - **`401 Unauthorized` (expired FatSecret OAuth token on proxy):**
    - Title: **`FatSecret oturumu yenilenmeli`**
    - Body: **`Proxy tarafındaki FatSecret erişim jetonu geçersiz veya süresi dolmuş.`**
    - Primary CTA: **`Tekrar dene`**
  - **`429 Too Many Requests`:**
    - Title: **`Çok fazla istek gönderildi`**
    - Body: **`FatSecret geçici sınırına ulaşıldı. Birkaç saniye bekleyip tekrar dene.`**
    - Primary CTA: **`Tekrar dene`**
  - **`CONFIG_ERROR` (missing proxy URL):**
    - Title: **`Proxy adresi ayarlanmamış`**
    - Body: **`Besin kaydı için FatSecret proxy bağlantısı yapılandırılmalı.`**
    - Primary CTA: **`Tekrar dene`** *(only if URL can be reloaded; otherwise omit CTA)*

---

## 5. "Dünün aynısı" (Copy Yesterday's Meal)

Copying yesterday's meal is a first-class workflow because a two-meal lifter frequently repeats lunch or dinner, and yesterday's `DiaryEntry` items already contain authoritative `foodId`, `servingId`, and `numberOfUnits`—completely bypassing weak Turkish search.

### 5.1 Where It Lives

1. **Primary home — Inline Quick-Copy Chip inside `FoodLogComposer`:**
   - Sits directly beneath the text input row as a single quiet hairline row (`backgroundColor: colors.surfaceSubtle`, `borderWidth: 1`, `borderColor: colors.border`, `borderRadius: 7`, `height: 40 dp`, **never** a filled primary button):
   - Icon (`repeat-outline`) + label: **`Dünün aynısı · Öğle (3 öğe · 625 kcal)`** + subtle trailing chevron `›`.
   - Dynamically tracks the currently selected meal pill (`Öğle` → yesterday's `Lunch`, `Akşam` → yesterday's `Dinner`, `Ara Öğün` → yesterday's `Other`, `Kahvaltı` → yesterday's `Breakfast`).
2. **Conditional Visibility (Zero Clutter Rule):**
   - Shown **only when**:
     1. Yesterday's diary (`getDiary(yesterday)`) loaded with ≥ 1 entry in the currently selected meal, **AND**
     2. Today's diary currently has **0 entries** in that meal, **AND**
     3. The composer text input is empty.
   - Once today's `Öğle` is logged, the chip disappears for `Öğle`. Switching the pill to `Akşam` (still empty today) immediately reveals **`Dünün aynısı · Akşam (2 öğe · 710 kcal)`**.
   - If the user has 0 entries for the entire day (`nonEmptyMeals.length === 0`), the empty-state card at the bottom stays quiet and points upward (does not duplicate the chip, avoiding double triggers).

### 5.2 Interaction & Data Flow

1. **Background prefetch:** Alongside `client.getDiary(today)`, `NutritionTab` silently fetches `client.getDiary(yesterday)` in parallel (cached per local date string in memory). If yesterday's fetch fails, suppress the chip quietly—never show an error card for yesterday.
2. **On tap:**
   - Opens `FoodLogConfirmModal` directly in `REVIEWING` state—**zero `/search` calls**.
   - Every item from yesterday's matched meal is hydrated as `auto_accepted` (compact `72 dp` row) carrying its exact `foodId`, `servingId`, `numberOfUnits`, and `servingDescription`.
   - User can still edit any gram quantity inline, remove an item with `×`, or tap `Değiştir ▾` to swap a food.
   - Tapping **`Kaydet`** runs the standard `CHECKING_DUPLICATES → WRITING → COMMITTED` path.
   - Total effort to log a repeated 3-item meal: **2 taps** (`Dünün aynısı` → `Kaydet`).

---

## 6. Accessibility & Platform Notes

### 6.1 Touch Targets & Hit Slop

- Every interactive target meets `≥ 44 × 44 dp` (iOS) / `≥ 48 × 48 dp` (Android) via layout height or `hitSlop`:
  - Primary CTA (`Kaydet`, `Çözümle`, retry buttons): `height: 48 dp`.
  - Candidate chips: `height: 50 dp`, `minWidth: 124 dp`, `gap: 6 dp`.
  - Meal selector pills: `height: 36 dp` with `hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}`.
  - Inline gram `TextInput` wrapper: `height: 36 dp` (`minWidth: 72 dp`) with `hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}`.
  - Compact icon controls (`×` remove item, clear search, sheet close): minimum `28 × 28 dp` visual frame + `hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}` (matching existing `NutritionTab.tsx` / `ExerciseSwapModal.tsx` pattern).
  - `"Dünün aynısı"` chip: `minHeight: 44 dp` full-width row.

### 6.2 Screen-Reader Labels (TalkBack / VoiceOver — Turkish)

| Element | `accessibilityRole` | `accessibilityLabel` / State / Live Region |
| --- | --- | --- |
| Composer `TextInput` | `none` (native input) | `Yediklerini yaz, örneğin 150 gram tavuk göğsü, 50 gram makarna` |
| Meal selector pill | `radio` | `{mealLabel} öğünü`, `accessibilityState={{ selected }}` |
| `Çözümle` button | `button` | `Öğünü çözümle ve kontrol et` |
| `Dünün aynısı` chip | `button` | `Dünün {mealLabel} öğününü kopyala, {count} öğe, {kcal} kalori` |
| Sheet running total strip | `summary` | `accessibilityLiveRegion="polite"`, `Toplam {kcal} kalori, {p} gram protein, {k} gram karbonhidrat, {y} gram yağ` |
| Gram `TextInput` | `none` (native input) | `{foodName} miktarı, gram` |
| Candidate chip | `radio` | `{foodName}, {qualifier}, 100 gramda {kcal100} kalori, {p100} gram protein`, `accessibilityState={{ selected }}` |
| Item remove `×` | `button` | `{foodName} öğesini listeden çıkar` |
| Duplicate / partial-failure banner | `alert` | `accessibilityLiveRegion="assertive"` |
| Decorative `Ionicons` | — | `accessible={false}`, `importantForAccessibility="no"` |

### 6.3 Color Contrast & Dual-Theme Parity

- Never communicate `needs_review`, `auto_accepted`, `written`, or `failed` by border color alone. Always pair border tint with an icon and Turkish text pill (`Pişmiş / çiğ?`, `Kaydedildi`, `Yazılamadı`).
- Both `DARK_COLORS` (`#09090B` bg) and `LIGHT_COLORS` (`#F7F7F5` bg) use `colors.textPrimary` for all numeric values (`kcal`, grams, `kcal/100g`) and pastel tokens only for pill ink/backgrounds (`pastel.amber` `#9A6B20` on `#FEF3DC`, `pastel.green` `#3F7D58` on `#E6F4EA`, `pastel.rose` `#B55353` on `#FCE8E8`).

### 6.4 Keyboard Behavior on Android

1. **Inline composer on `NutritionTab`:**
   - `AndroidManifest.xml` already sets `android:windowSoftInputMode="adjustResize"` on `.MainActivity`.
   - Because `App.tsx` positions the 5-tab `bottomNavContainer` as `position: 'absolute', bottom: 14`, Android's `adjustResize` lifts the floating tab bar above the keyboard while typing. Placing the composer high in the scroll view (immediately under `Günlük Toplam`) ensures the input and `Çözümle` button stay comfortably above the lifted bar without requiring changes to `App.tsx`.
   - Keep `keyboardShouldPersistTaps="handled"` and add `keyboardDismissMode="on-drag"` on `NutritionTab`'s `ScrollView` so tapping `Çözümle` or a meal pill works on the first tap.
2. **Confirm sheet inside `<Modal>` on Android:**
   - React Native `<Modal>` mounts in a separate Android `Dialog` window where `MainActivity`'s `adjustResize` is unreliable across Android 11–15 (especially under Android 15 edge-to-edge).
   - Wrap the sheet container inside `<KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>` AND subscribe to `Keyboard.addListener('keyboardDidShow' / 'keyboardDidHide')` on Android as a fallback so the focused gram input and sticky `Kaydet` footer never disappear behind the numeric keypad.
   - Gram `TextInput` settings: `keyboardType="decimal-pad"`, `returnKeyType="done"`, `selectTextOnFocus={true}` (so tapping `150` lets the user type `180` directly), and normalize both `,` and `.` decimals (Turkish Gboard defaults to `,`).
   - `ScrollView` inside the modal **must** set `keyboardShouldPersistTaps="handled"` so tapping a candidate chip or `Kaydet` while editing grams fires immediately on the first tap.

### 6.5 Safe-Area Under the Tab Bar & Modal Bottom Inset

- **Inside `NutritionTab`:** `App.tsx`'s `SafeAreaView` wraps `edges={['right', 'bottom', 'left']}`, and the floating `bottomNavContainer` sits at `bottom: 14` with `54 dp` height (`68 dp` total), masked by a `132 dp` `bottomFade` gradient. Maintain `paddingBottom: 108 + insets.bottom` on `NutritionTab`'s `ScrollView` `contentContainerStyle` so the final meal card and offline queue banner scroll completely above the tab bar and opaque fade region.
- **Inside `FoodLogConfirmModal` & `FoodSearchFallbackModal`:** Because `<Modal>` renders outside `App.tsx`'s `SafeAreaView`, the sticky footer **must** read `useSafeAreaInsets()` and apply `paddingBottom: Math.max(insets.bottom, 16)`. This protects the `Kaydet` button from Android gesture-navigation pills, 3-button navigation bars, and iOS home indicators.

---

## 7. ASCII Wireframes

Fixed-width portrait mobile frames (`390 × 844 dp` / `360 × 800 dp` logical layout).

### 7.1 State 1 — Empty (`Beslenme` Tab, 12:35 Local Time, No Entries Today)

```text
+------------------------------------------+
| FitHash            [🔥 12] [◐] [⚙]      |
+------------------------------------------+
| Beslenme                    Bugün · 28.11|
|                                          |
| +--------------------------------------+ |
| | GÜNLÜK TOPLAM              [ 0 kayıt]| |
| | 0 kcal                               | |
| | [----------------------------------] | |
| | [Protein ] [Karbonhidrat] [Yağ     ] | |
| | [  0 g   ] [    0 g     ] [  0 g   ] | |
| +--------------------------------------+ |
|                                          |
| +--------------------------------------+ |
| | [Öğle*] [Akşam] [Ara Öğün] [Kahvaltı]| |
| |                                      | |
| | +----------------------------------+ | |
| | | ✎ 150 g tavuk göğsü, 50 g makar… | | |
| | +----------------------------------+ | |
| |                                      | |
| | +----------------------------------+ | |
| | | ↻ Dünün aynısı · Öğle            | | |
| | |   3 öğe · 625 kcal             › | | |
| | +----------------------------------+ | |
| +--------------------------------------+ |
|                                          |
| Bugünün Öğünleri       Yenilemek için ↓  |
| +--------------------------------------+ |
| |                 🍽                    | |
| |      Bugün henüz besin kaydı yok     | |
| |  Yukarıya yediklerini yaz veya       | |
| |  dünün öğününü tek dokunuşla kopyala.| |
| +--------------------------------------+ |
|                                          |
| [Antrenman][*Beslenme*][Analiz][Geç][Küt]|
+------------------------------------------+
```
*Calm check:* **0 filled primary buttons** while composer is empty. Typing `"150 g tavuk…"` reveals a single monochrome **`Çözümle`** button inside the composer card.

### 7.2 State 2 — Reviewing (`FoodLogConfirmModal` for 3 Items, Zero Scroll Needed)

```text
+------------------------------------------+
|░░░░░░░░░░░░░ (dimmed scrim) ░░░░░░░░░░░░░|
+==========================================+
|                  ======                  |
| [☀ Öğle Yemeği · Bugün ▾]           [✕] |
| 442 kcal        [P 53g] [K 40g] [Y 6g]   |
|------------------------------------------|
|                                          |
| +--------------------------------------+ | <- amber 1px border
| | tavuk göğsü  [Pişmiş / çiğ?] 248 kcal✕|
| | [ 150 ] g    P 46.5 · K 0 · Y 5.4    | |
| | +----------------+ +---------------+ | |
| | |✓Tavuk Göğsü    | | Tavuk Göğsü   | | |
| | | [Pişmiş]       | | [Çiğ]         | | |
| | | 165 kcal · P31 | | 114 kcal · P23| | |
| | +----------------+ +---------------+ | |
| +--------------------------------------+ |
|                                          |
| +--------------------------------------+ | <- amber 1px border
| | makarna     [Kuru / pişmiş?] 180 kcal✕|
| | [  50 ] g    P 6.5 · K 37.0 · Y 0.8  | |
| | +----------------+ +---------------+ | |
| | |✓Makarna        | | Makarna       | | |
| | | [Kuru]         | | [Pişmiş]      | | |
| | | 360 kcal · P13 | | 131 kcal · P5 | | |
| | +----------------+ +---------------+ | |
| +--------------------------------------+ |
|                                          |
| +--------------------------------------+ | <- neutral border (compact)
| | ✓ Sriracha Sos  [Sos]         14 kcal✕|
| | [  15 ] g   93 kcal/100g  Değiştir ▾ | |
| +--------------------------------------+ |
|                                          |
|------------------------------------------|
| 2 öğe kontrol bekliyor — pişmiş/çiğ seç. |
| +======================================+ |
| |           Kaydet · 3 öğe             | | <- single primary CTA
| +======================================+ |
+==========================================+
```
*Note:* Candidate chip bottom lines display per-100 g anchors (`165 kcal/100g · P31`, abbreviated above only to fit the 42-char ASCII box; in UI, chips are `≥ 132 dp` wide and display `165 kcal/100g · P31`). Trailing `Başka ara…` chip sits immediately right in the horizontal chip strip.

### 7.3 State 3 — Partially Failed (2 of 3 Written, 1 Failed)

```text
+------------------------------------------+
|░░░░░░░░░░░░░ (dimmed scrim) ░░░░░░░░░░░░░|
+==========================================+
|                  ======                  |
| [☀ Öğle Yemeği · Bugün]             [✕] |
| 442 kcal · 2/3 kaydedildi                |
|------------------------------------------|
|                                          |
| +--------------------------------------+ | <- amber/rose alert banner
| | ! 3 öğeden 2'si kaydedildi           | |
| |   1 öğe FatSecret'a yazılamadı.      | |
| |   Kaydedilenler günlüğüne eklendi;   | |
| |   yalnızca kalan öğe tekrar          | |
| |   denenecek.                         | |
| +--------------------------------------+ |
|                                          |
| +--------------------------------------+ | <- locked green row
| | ✓ Tavuk Göğsü (Pişmiş) · 150 g       | |
| |   248 kcal              [Kaydedildi] | |
| +--------------------------------------+ |
|                                          |
| +--------------------------------------+ | <- locked green row
| | ✓ Makarna (Kuru) · 50 g              | |
| |   180 kcal              [Kaydedildi] | |
| +--------------------------------------+ |
|                                          |
| +--------------------------------------+ | <- rose 1px border (editable)
| | ! Sriracha Sos                14 kcal✕|
| |   [Yazılamadı · Bağlantı zaman aşımı]| |
| | [  15 ] g   93 kcal/100g  Değiştir ▾ | |
| +--------------------------------------+ |
|                                          |
|------------------------------------------|
| +======================================+ |
| |      Kalan 1 öğeyi tekrar dene       | | <- single primary CTA
| +======================================+ |
|              Şimdilik kapat              | <- plain ghost link
+==========================================+
```

---

## 8. Component & Module Inventory

Names follow existing FitHash folder conventions strictly: flat PascalCase components in `src/components/`, screen in `src/screens/`, domain services in `src/services/fatsecret/`, unit tests in `tests/`.

### 8.1 UI Components (`src/components/` & `src/screens/`)

| Path | Responsibility |
| --- | --- |
| `src/screens/NutritionTab.tsx` *(existing — modify)* | Replaces read-only `Besin Ara` block with `FoodLogComposer` and `FoodLogQueueBanner`; prefetches yesterday's diary in parallel; wires per-meal `+ Ekle` ghost buttons; hosts `FoodLogConfirmModal`. |
| `src/components/FoodLogComposer.tsx` *(new)* | Inline meal pill strip (`Öğle`, `Akşam`, `Ara Öğün`, `Kahvaltı`), free-text `TextInput`, conditional single `Çözümle` CTA (visible only when non-empty), and conditional `Dünün aynısı` quick-copy chip. |
| `src/components/FoodLogConfirmModal.tsx` *(new)* | Bottom-anchored slide-up `<Modal>` owning the `REVIEWING`, `DUPLICATE_WARNING`, `WRITING`, `PARTIAL_FAILURE`, and `PROXY_ERROR` states, sticky running-total header, Android keyboard handling, and single-CTA sticky footer. |
| `src/components/FoodLogItemRow.tsx` *(new)* | Renders one parsed item in compact (`auto_accepted` / `user_confirmed`), expanded (`needs_review` / `unresolved`), locked (`written`), skipped (`skipped_duplicate`), or error (`failed`) presentation with inline editable gram `TextInput`. |
| `src/components/FoodCandidateChips.tsx` *(new)* | Horizontal chip strip showing up to 3 resolved candidates (short name, cooked/raw/dry/brand qualifier pill, `kcal/100g`, `P/100g`) plus trailing `Başka ara…` trigger. |
| `src/components/FoodSearchFallbackModal.tsx` *(new)* | Compact nested search modal opened when the user taps `Başka ara…` on a single row; searches via `client.searchFoods` + hydrates via `client.getFood` and returns the chosen candidate to that row. |
| `src/components/FoodLogQueueBanner.tsx` *(new)* | Quiet inline banner rendered on `NutritionTab` when `@fitness_nutrition_log_queue_v1` holds queued offline entries or unresolved raw-text drafts, with `Şimdi dene` / `Onayla` / `Düzenle` secondary actions. |

### 8.2 Domain Services (`src/services/fatsecret/`)

| Path | Responsibility |
| --- | --- |
| `src/services/fatsecret/types.ts` *(existing — extend)* | Adds types for parsed clauses, hydrated candidates (with `kcalPer100g`, `proteinPer100g`, qualifier), review status/reasons, draft batch state, queued offline entries, and user preference mappings. |
| `src/services/fatsecret/date.ts` *(existing — extend)* | Adds `getYesterdayDateString` (`Europe/Istanbul` calendar math) and `getDefaultMealForLocalTime` (`05:00–16:29 → Lunch`, `16:30–21:29 → Dinner`, `21:30–04:59 → Other`). |
| `src/services/fatsecret/client.ts` *(existing — extend)* | Adds `getFood(foodId)` (`GET /food/:id`) and `logFood(request)` (`POST /log`) using existing `fetch` + timeout + `FatSecretClientError` mapping. |
| `src/services/fatsecret/parser.ts` *(new)* | Multi-item Turkish free-text splitter and single-clause parser (quantity, weight/count unit, parenthetical grams, brand tokens, cooking-state tokens), ported from `tools/nutrition-spike/parser.mjs`. |
| `src/services/fatsecret/resolver.ts` *(new)* | Orchestrates alias resolution, parallel `/search` + `/food/:id` hydration (top 3 candidates), cooked/raw/dry qualifier derivation, and the 6-gate `auto_accepted` vs `needs_review` classifier. |
| `src/services/fatsecret/logQueue.ts` *(new)* | `AsyncStorage` persistence for offline queue (`@fitness_nutrition_log_queue_v1`) and learned food preferences (`@fitness_nutrition_food_prefs_v1`), duplicate fingerprinting against `DiaryDay`, sequential batch writer preserving partial success, and online auto-flush. |
| `src/services/fatsecret/index.ts` *(existing — extend)* | Re-exports new parser, resolver, queue, date, and client helpers. |

### 8.3 Unit Tests (`tests/`)

| Path | Coverage |
| --- | --- |
| `tests/fatsecretParser.test.ts` *(new)* | Multi-item splitting (commas, newlines, `ve`), Turkish units, fractions, parenthetical weights, brand & cooked/raw token extraction. |
| `tests/fatsecretResolver.test.ts` *(new)* | All 6 confidence gates (cooked/raw chicken, dry/cooked pasta, branded yogurt collapse, ≤ 45 kcal condiment fast-pass, ≥ 350 kcal / > 1,200 kcal guards, history fast-track). |
| `tests/fatsecretLogQueue.test.ts` *(new)* | Sequential partial-failure recovery (no re-write of `written` items), duplicate detection (`±10%` grams + same `foodId`/`meal`), offline queue persistence & auto-flush. |
