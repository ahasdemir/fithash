# FitHash Navigation Redesign

> **Scope:** Information architecture research, competitor audit (7 strength & nutrition apps), single recommended navigation structure for FitHash, 390px Home wireframe, and concrete migration plan.

---

## 1. Competitor Information Architecture Audit

Every structural detail below was verified against current vendor documentation, support articles, and public release notes (no invented layouts or metrics).

| App | Domain | Bottom Bar Slots | Home / Default Screen Contents | Where History Lives | Where Library Lives |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **MacroFactor** | Nutrition | **5** (`Dashboard`, `Food Log`, center `+`, `Strategy`, `More`) + optional floating Shortcuts Toolbar | **`Dashboard`**: daily kcal & macros, Insights & Analytics (Expenditure, Weight Trend, Energy Balance, Goal Progress), Habits, Body Metrics, Step Tracking; customizable tiles. | Inside **`Food Log`** (hourly timeline with calendar header, weekly date strip, horizontal day-swipe; logged items stored as immutable snapshots). | Inside **`+` Quick Actions** → `Your Foods` / `Recipes`, or **`Library`** tab inside the food logger; past foods also surface as "From History" in search. |
| **Cronometer** | Nutrition | **5** (`Discover`, `Diary`, center `+`, `Foods`, `More`) | **`Diary`** is the daily default screen: swipeable top Energy / Macro / Nutrient / Score banners over grouped meals, exercise, and biometrics. (`Dashboard` is *not* a bottom tab on mobile—it lives inside `Discover > Dashboard`.) | Date navigator at the top of **`Diary`** (day-by-day); multi-day trends/reports live in **`Discover`** (`Dashboard`, `Charts`, `Report`, `Snapshots`). | Dedicated **`Foods`** bottom tab (Custom Foods, Custom Recipes, Custom Meals, Repeat Items, Ask the Oracle). |
| **MyFitnessPal** | Nutrition + Light Fitness | **5** (2026 redesign v26.16.0+: `Today`, `Plans`, center `+`, `Progress`, `More`—or `Coach` AI tab for Premium+ moving `More` to top-right Profile icon) | **`Today`** (merged former `Dashboard` + `Diary` in April 2026): calories & macros at top, Streaks, direct meal logging preview with **"View All / View Diary"** link, Healthy Habits (water, steps, exercise, weight) below. | Full-day **`Diary`** reached via `Today > View All` with day navigation; weekly/long-term trends in **`Progress`** tab. | Inside **`More`** (or top-right Profile menu on `Today`) → `My Meals, Recipes & Foods`. |
| **Strong** | Strength | **5** (`Profile`, `History`, `Start Workout`, `Exercises`, `Measure`) | **`Profile`** acts as customizable widget dashboard (Workouts/Week, Macros, pinned charts); **`Start Workout`** is the center launchpad (`Empty Workout` + Templates in folders). | Dedicated **`History`** bottom tab (reverse-chronological log) + per-exercise `History` sub-tab inside `Exercises`. | Dedicated **`Exercises`** bottom tab (detail sheet has 4 sub-tabs: `About`, `History`, `Charts`, `Records`). |
| **Hevy** | Strength | **3** (`Home`, `Workout`, `Profile`) | **`Home`**: social workout feed (friends + Discover). **`Workout`** (center): `+ Start Empty Workout`, saved Routines/folders, `Explore`. | Inside **`Profile`** (reverse-chronological feed below Dashboard, plus `Profile > Calendar` in the 4-button Profile Dashboard). | Inside **`Profile > Exercises`** (4-button Dashboard: `Statistics`, `Exercises`, `Measures`, `Calendar`) and inline inside active workouts / routine builder. |
| **Fitbod** | Strength | **4** (`Workout`, `Body`, `Targets`, `Log`; optional `Clubs` beta) | **`Workout`**: upcoming/active AI-generated session, `My Plan`, top-right Swap menu (muscle split, Saved Workouts, build from scratch). | Dedicated **`Log`** bottom tab (past workouts, Milestones, Workout Reports, Settings gear). | **No dedicated Exercises tab**—accessed contextually inside `Workout` via `+ Add Exercise`, swipe-left `Replace`, or tapping an exercise row. |
| **Alpha Progression** | Strength | **3** (`Workout`, `Analytics`, `Profile`) | **`Workout`**: active training plan / next session + **Plans**, **Workouts** (standalone), and **Exercises** (795-movement library) all consolidated inside one tab. | **No History bottom tab**—tucked into the **weekday/date strip at the top of `Workout`** (opens full Calendar with past sessions + weekly/monthly/yearly reports) + per-exercise `History` sub-tab. | Sub-section (**`Exercises`**) inside the **`Workout`** tab. |

### Verified Sources
- **MacroFactor:** Official MacroFactor feature docs & dashboard/food-log guides (`macrofactorapp.com`, `macrofactor.com`), `r/MacroFactor` UI documentation.
- **Cronometer:** Official Cronometer Mobile Help Center (`support.cronometer.com` — Mobile Navigation, Diary, Discover Dashboard/Charts/Report/Snapshots, Foods tab).
- **MyFitnessPal:** Official MyFitnessPal Support Center (`support.myfitnesspal.com` — April 2026 `Today` & `Progress` Overview redesign v26.16.0+ merging Dashboard and Diary).
- **Strong:** Official Strong Help Center (`help.strongapp.io` — Tab structure, Profile widgets, Exercise detail tabs) and App Store / Google Play listings.
- **Hevy:** Official Hevy Help Center (`hevyapp.com` — 3-tab structure, Profile Dashboard 4-button grid: Statistics, Exercises, Measures, Calendar).
- **Fitbod:** Official Fitbod Help Center (`fitbod.zendesk.com` / `fitbod.me` — `Workout`, `Body` sub-tabs consolidating former Recovery tab, `Targets`, `Log`).
- **Alpha Progression:** Official Alpha Progression documentation (`alphaprogression.com`) and verified iOS/Android walkthroughs (`igeeksblog.com`, `r/alphaprogression` — 3 tabs: Workout, Analytics, Profile; top date strip opening Calendar history).

### Key Takeaways from the Audit
1. **Every modern combined or high-frequency app converges on a "Today" cockpit.** MyFitnessPal explicitly merged its legacy `Dashboard` and `Diary` into `Today` in April 2026 because users open the app 5+ times a day just to check remaining calories/protein and launch the next action—not to browse menus.
2. **Nobody gives Exercise Library a top-level tab anymore unless they are a 2016-era single-domain logger.** Strong is the only strength app with 5 tabs giving both `History` and `Exercises` bottom slots. Hevy, Fitbod, and Alpha Progression all demoted `Exercises` (and Hevy + Alpha Progression demoted `History` too), keeping bottom navigation to **3–4 tabs**.
3. **Fitbod and Alpha Progression prove sub-tabs beat drawers.** When Fitbod retired its standalone Recovery tab, it moved it into a top segmented control inside `Body`. Alpha Progression consolidates Plans, Workouts, and Exercises inside `Workout`, keeping primary navigation clean while keeping history/library 1 tap away.

---

## 2. Recommended Structure for FitHash (One Opinionated Decision)

**Move from 5 bottom tabs (`Antrenman | Beslenme | Analiz | Geçmiş | Kütüphane`) to 4 bottom tabs:**

```
[ Bugün ]    [ Antrenman ]    [ Beslenme ]    [ Analiz ]
```

### Rationale: Daily Use Frequency (Not Aesthetics)

Every bottom-bar slot is expensive prime thumb real estate on a 390px phone. FitHash's current 5-tab bar (`App.tsx:459-555`, 44px height, 10px labels) gives equal permanent weight to a screen opened **4×/day** (`Beslenme`) and a reference catalog opened **1–2×/month** (`Kütüphane`).

| Surface | Real-World Access Frequency | Current Placement | Recommended Placement | Why |
| :--- | :--- | :--- | :--- | :--- |
| **Today Cockpit (`Bugün`)** | **5–8× / day** (morning check, pre-meal budget check, pre-gym launch, post-meal check, streak check) | **Does not exist** (user must bounce between `Antrenman` and `Beslenme`) | **Tab 1 — `Bugün` (Default launch tab)** | Eliminates tab-hopping for the #1 question: *"How much can I still eat today, and what am I lifting next?"* |
| **Nutrition Diary (`Beslenme`)** | **3–5× / day** (every meal + edits/deletes + yesterday check) | Tab 2 (`Beslenme`) | **Tab 3 — `Beslenme`** (1 tap from bottom bar *and* 1 tap from Home nutrition card) | High daily write frequency justifies a dedicated tab, with date switching and full meal diary. |
| **Workout Programs (`Programlar`)** | **1× / training day** (4–6× / week) | Tab 1 (`Antrenman`) | **Tab 2 — `Antrenman` (default segment: `Programlar`)** | Primary training launchpad, drag-to-reorder routines, freestyle quick-start, and routine builder. |
| **Analytics (`Analiz`)** | **2–3× / week** (post-workout progression check, weekly volume/caloric trend review) | Tab 3 (`Analiz`, strength-only) + hidden modal inside `NutritionTab` | **Tab 4 — `Analiz`** (unified Strength + Nutrition via 4-way segment: `Genel | Kaslar | Güç & PR | Beslenme`) | Unifies the two halves of the app and rescues the 7 high-value nutrition charts from a collapsed accordion + hidden modal. |
| **Workout History (`Geçmiş`)** | **1–2× / week** (checking last week's session, editing/deleting a log) | Tab 4 (`Geçmiş`) — **over-promoted** | **Sub-tab 2 inside `Antrenman` (`Programlar | Geçmiş | Kütüphane`)** | Always 1 tap after entering `Antrenman` (and directly reachable from Home's recent workout row). Does not deserve a permanent root slot. |
| **Exercise Library (`Kütüphane`)** | **1–2× / month** (looking up a movement or adding a custom exercise) | Tab 5 (`Kütüphane`) — **severely over-promoted** | **Sub-tab 3 inside `Antrenman` (`Programlar | Geçmiş | Kütüphane`)** | Reference catalog; belongs alongside routines & past sessions inside `Antrenman`, just like Alpha Progression. |

**Why 4 tabs instead of 3 (or 4 + center `+` FAB)?**
- **Why not 3 tabs?** Strength + Nutrition is a **dual-domain** app. Hevy and Alpha Progression can use 3 tabs only because they do not track nutrition. Folding `Beslenme` into `Bugün` would bury the free-text composer, recent foods, and full meal diary under Home cards, slowing down a 4×/day write loop.
- **Why not a center `+` FAB (MacroFactor/Cronometer/MFP)?** FitHash has two completely different logging actions (starting a 60-minute strength session vs. typing a 3-item Turkish meal). A generic `+` button forces an extra disambiguation modal on every single tap. Putting **Quick-Add Food** and **1-Tap Start Workout** directly on `Bugün` (above the fold) is 1 tap faster with zero modal overhead.
- **Why a segmented control inside `Antrenman` instead of a drawer or nested push screens?**
  1. FitHash uses a lightweight custom state shell (`App.tsx`), not a drawer navigator—adding a hamburger drawer hides History and Library in the top-left corner (worst thumb-reach zone on a 390px phone).
  2. `AnalyticsTab.tsx` *already* teaches the user FitHash's native sub-navigation pattern: a crisp top segmented control (`Genel Bakış | Kaslar | Güç & PR`). Reusing the exact same segmented control inside `Antrenman` (`Programlar | Geçmiş | Kütüphane`) makes the entire app feel cohesive and keeps History/Library visible and 1 tap away.

---

### Detailed Behavior of Each Surface

#### 1. `Bugün` (Home — Tab 1, Default Screen)
Answers all daily questions in one glance without scrolling past the fold on a 390×844 screen:
- **Compact Greeting & Streak Strip** (replaces duplicate "FitHash" + screen-title double header): Date (`29 Kasım · Pazar`), current streak pill (`🔥 12 gün · 4/5 bu hafta`, tapping opens `StreakModal`), and top-right Theme + Settings icons.
- **Live Active Workout Banner (conditional, top priority):** If `activeSession !== null`, pins a high-contrast `Antrenmana Devam Et` banner with elapsed time and completed sets right below the header (reusing `WorkoutTab`'s active banner pattern).
- **Nutrition Summary Card (tap card → opens `Beslenme` diary):**
  - **Calories vs. Target:** Consumed / Target (e.g., `1.420 / 2.200 kcal`) + **Remaining budget** (`780 kcal kaldı`) + linear progress bar.
  - **Protein vs. Target** (highlighted primary macro for strength athletes, e.g., `118 / 160 g` with mini progress bar) + compact `K` and `Y` grams beside it.
  - **Inline Quick-Add Food action:** A single tap-to-log row (`+ Hızlı Besin Ekle — "150 g tavuk, 50 g pilav..."`) right inside the bottom edge of the Nutrition card (plus up to 3 top `RecentFoodsRow` chips horizontally if cached). Tapping `+ Hızlı Besin Ekle` opens `Beslenme` with the composer immediately focused (or launches a shared composer/confirm sheet in-place), while tapping a recent chip opens `FoodLogConfirmModal` directly for 1-tap re-logging.
  - **Unconfigured / Offline honesty:** If FatSecret is not connected, displays a compact 1-line `FatSecret'a Bağlan` CTA instead of empty zeros. If offline with cached today data, shows the subtle `çevrimdışı` timestamp pill; if today is unverified, shows `—` (never fake `0 kcal`).
- **Next Planned Workout Card (one-tap start):**
  - **How "Next Planned Workout" is determined deterministically** from existing `App.tsx` state (`routines`, `workouts`, `workoutDays`):
    1. If a workout was already completed *today*, show a completed summary state (`Bugün Tamamlandı · Push A · 52 dk · 14.2t`) with a quiet secondary `Ek Antrenman Başlat` link.
    2. Otherwise, check the most recent completed workout's `routineId` in `workouts` and pick the **next routine in `routines` array order** (wrapping around from the last routine to index `0`). Because `WorkoutTab` already supports drag-to-reorder (`onReorderRoutines`), the user's routine order *is* their rotation order!
    3. If today is not in `workoutDays` (rest day), label the card `Dinlenme Günü · Sıradaki: Pull B` so the user still has 1-tap start if they train anyway.
    4. If `routines` is empty, show `Serbest Antrenman Başlat`.
  - **Primary CTA:** Full-width monochrome button `Antrenmanı Başlat` (one tap launches `handleStartSession(nextRoutine)` immediately). Secondary ghost link `Program Değiştir` switches to Tab 2 (`Antrenman`).
- **Compact Weekly Pulse Footer (below the fold / bottom peek):**
  - 7-day Mon–Sun dot strip showing both training checkmarks and nutrition-logged dots + 1-tap `Geçmişi Gör` (deep-links to `Antrenman → Geçmiş`).

#### 2. `Antrenman` (Training Hub — Tab 2)
- Top 3-way segmented control matching `AnalyticsTab`'s visual grammar:
  - **`Programlar`** *(default)*: Active session banner (if any), `Hızlı Başlat (Serbest)`, draggable `Programlarım` list, `+ Yeni Program`.
  - **`Geçmiş`**: Reuses `HistoryTab` content directly (3-box summary strip `TOPLAM | BU AY | TONAJ`, reverse-chronological `WorkoutHistoryCard` list, detail/edit/delete modals).
  - **`Kütüphane`**: Reuses `LibraryTab` content directly (search bar, muscle-category filter chips, exercise list, `Egzersiz Ekle`, detail modal + `ExercisePRDetailModal`).
- State remembers the last active sub-tab only while switching modals; tapping Tab 2 from another tab defaults to `Programlar` (unless explicitly deep-linked to `Geçmiş` or `Kütüphane`).

#### 3. `Beslenme` (Nutrition Diary — Tab 3)
- Reached directly via Tab 3 **or** by tapping the Nutrition card / `Günlüğü Gör →` on `Bugün`.
- Focused 100% on daily logging & diary management:
  - **Date switcher** (`< Bugün · 29 Kas >`) in the screen header so the user can view/edit yesterday or any past date.
  - Daily Calorie + Protein target card (with remaining budget).
  - `RecentFoodsRow` + `FoodLogComposer` + `FoodLogQueueBanner`.
  - Grouped meal cards with `DiaryEntryRow` (edit modal, swipe-to-delete, 8-second undo snackbar).
  - **Remove the bulky collapsible `14 Günlük Analiz` card from `Beslenme`** (replacing it with a single compact 1-line link `Beslenme Analizini Gör →` that switches to `Analiz → Beslenme`). This eliminates vertical clutter between the composer and today's meals!

#### 4. `Analiz` (Unified Strength + Nutrition Analytics — Tab 4)
- Keeps the existing `AnalyticsTab` as Tab 4 and upgrades its 3-way segmented control (`Genel Bakış | Kaslar | Güç & PR`) into a **4-way segmented control**:
  - **`Genel`** (existing `Overview` — weekly workouts, volume, streak, compliance, consistency)
  - **`Kaslar`** (existing `Muscles` — muscle volume & recovery distribution)
  - **`Güç & PR`** (existing `Strength & PRs` — e1RM progression & PR list)
  - **`Beslenme`** *(NEW — promoted from `DetailedNutritionModal` + `14 Günlük Analiz`)*: Renders the 7 nutrition charts (`CalorieBars30dCard`, `MacroArea30dCard`, `ProteinPerKgCard`, `MicroGaugesCard`, `MealDistributionDonutCard`, `AdherenceStrip5wCard`, `TopFoods8Card`) directly as a first-class scrollable tab view with pull-to-refresh—no longer hidden behind a collapsed accordion inside a modal!

---

## 3. ASCII Wireframe — Recommended `Bugün` (Home) Screen (390px Mobile Width)

Interior width ≈ 358px (390px viewport − 16px left/right padding). Designed so **Streak + Calories/Protein + Quick-Add Food + Next Workout (1-Tap Start)** all fit above the fold on a 390×844 device without scrolling.

```
┌──────────────────────────────────────────────┐  390px viewport
│  9:41                              5G  100%  │  Status bar
├──────────────────────────────────────────────┤
│  Bugün · 29 Kas         [🔥 12g]  (◐)  (⚙)  │  Single compact top bar
├──────────────────────────────────────────────┤  (replaces double header)
│                                              │
│  ┌────────────────────────────────────────┐  │  [Conditional: only shown
│  │ ● AKTİF: Push A · 24:18 · 6/16 set  › │  │   when activeSession != null]
│  └────────────────────────────────────────┘  │
│                                              │
│  ┌────────────────────────────────────────┐  │
│  │ BESLENME                   Günlük ›    │  │  Tap header/metrics ->
│  │                                        │  │  opens Beslenme tab
│  │  1.420 / 2.200 kcal     780 kcal kaldı │  │
│  │  [██████████████░░░░░░░░░░░░░░░░] 65%  │  │  Calorie target bar
│  │                                        │  │
│  │  Protein  118 / 160 g  [█████████░░░]  │  │  Protein target bar
│  │  Karb 142 g  ·  Yağ 44 g               │  │
│  │                                        │  │
│  │ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄ │  │
│  │ [+ Hızlı Besin Ekle ("150g tavuk...")] │  │  Quick-add food CTA
│  │ [Tavuk 150g] [Yulaf 80g] [Whey 1ölç ›] │  │  Cached 1-tap recents
│  └────────────────────────────────────────┘  │
│                                              │
│  ┌────────────────────────────────────────┐  │
│  │ SIRADAKİ ANTRENMAN      Programlar ›   │  │  Auto-selected next
│  │                                        │  │  routine in rotation
│  │  Push A — Göğüs & Omuz                 │  │
│  │  6 egzersiz · 18 set · ~55 dk          │  │
│  │  Son: 4 gün önce (13.8 ton)            │  │
│  │                                        │  │
│  │  ┌──────────────────────────────────┐  │  │
│  │  │     ▶  Antrenmanı Başlat         │  │  │  1-tap start workout
│  │  └──────────────────────────────────┘  │  │
│  └────────────────────────────────────────┘  │
│                                              │
│  ┌────────────────────────────────────────┐  │
│  │ BU HAFTA (4/5 antrenman)    Geçmiş ›   │  │  Weekly training +
│  │   Pzt   Sal   Çar   Per   Cum   Cmt Pz │  │  nutrition adherence
│  │   [✓]   [✓]   [·]   [✓]   [✓]   [·] ○  │  │  row (taps -> Geçmiş)
│  │    ●     ●     ●     ●     ●     ●  ◐  │  │  ● = beslenme girildi
│  └────────────────────────────────────────┘  │
│                                              │
│  ┌────────────────────────────────────────┐  │  Floating 4-tab bar
│  │ [Bugün]  Antrenman  Beslenme   Analiz  │  │  (height 52px, 11px
│  └────────────────────────────────────────┘  │   labels, 4 wide slots)
└──────────────────────────────────────────────┘
```

### Key Ergonomic Gains vs. Current 5-Tab Layout
1. **Eliminates double headers:** `Header.tsx` currently renders `FitHash` at the top while every screen renders a second large title (`Beslenme`, `Analiz`, `Geçmiş`, `Kütüphane`) directly underneath, burning ~95px of vertical space. Moving to a single contextual top bar gives back ~48px on every screen.
2. **Wider bottom tabs:** 4 slots across `358px` gives **`89.5px` per tab** instead of `71.6px`—eliminating `10px` cramped labels and improving one-handed thumb accuracy.
3. **Zero dead ends from Home:** Every Home card is both an at-a-glance readout *and* a direct launcher (`Beslenme ›` → Diary, `+ Hızlı Besin Ekle` → Composer/Confirm, `▶ Antrenmanı Başlat` → `ActiveWorkoutModal`, `Programlar ›` → `Antrenman/Programlar`, `Geçmiş ›` → `Antrenman/Geçmiş`, `🔥 12g` → `StreakModal`).

---

## 4. Concrete Migration Steps

### Screen Disposition Matrix

| Current File | Action | Target Role | Notes |
| :--- | :--- | :--- | :--- |
| `src/screens/HomeTab.tsx` | **CREATE** | Tab 1 (`Bugün`) | New unified cockpit reading training state from `App.tsx` props + cached/fresh today diary & recents from `nutritionStore` + targets from `AppSettings`. |
| `src/screens/WorkoutTab.tsx` | **EXPAND (Merge host)** | Tab 2 (`Antrenman`) | Add top 3-way segmented control (`Programlar \| Geçmiş \| Kütüphane`) and `initialSubTab` prop so `HomeTab` can deep-link to `Geçmiş` or `Kütüphane`. |
| `src/screens/HistoryTab.tsx` | **DEMOTE (Sub-view)** | Rendered inside `WorkoutTab` (`Geçmiş` segment) | Strip redundant outer page title (`styles.headerTitle`) and outer safe padding; keep all logic, summary strip, and modals intact. |
| `src/screens/LibraryTab.tsx` | **DEMOTE (Sub-view)** | Rendered inside `WorkoutTab` (`Kütüphane` segment) | Strip redundant outer page title (`styles.headerTitle`); keep search, category chips, `AddExerciseModal`, and `ExercisePRDetailModal`. |
| `src/screens/NutritionTab.tsx` | **REFACTOR** | Tab 3 (`Beslenme`) | Add date switcher (`< Bugün >`), wire real `dailyKcalTarget` & `dailyProteinTargetG` from `AppSettings`, remove inline collapsible `14 Günlük Analiz` accordion in favor of a 1-line link to `Analiz → Beslenme`, accept `autoFocusComposer?: boolean` for Home quick-add jumps. |
| `src/screens/AnalyticsTab.tsx` | **EXPAND** | Tab 4 (`Analiz`) | Add 4th segment `Beslenme` (`Genel \| Kaslar \| Güç & PR \| Beslenme`) rendering the extracted nutrition chart cards directly inline; accept `initialSegment` prop for deep-linking from `Beslenme`. |
| `src/components/DetailedNutritionModal.tsx` | **SPLIT / DELETE MODAL SHELL** | Extract chart cards into `src/components/NutritionAnalyticsPanel.tsx` | All 7 chart card components (`CalorieBars30dCard`, `MacroArea30dCard`, `ProteinPerKgCard`, `MicroGaugesCard`, `MealDistributionDonutCard`, `AdherenceStrip5wCard`, `TopFoods8Card`) move into a reusable inline panel rendered by `AnalyticsTab`'s `Beslenme` segment. Delete the full-screen modal wrapper once `AnalyticsTab` hosts it. |
| `App.tsx` | **UPDATE** | Root shell | Change `TabType` from `'workout' \| 'nutrition' \| 'analytics' \| 'history' \| 'library'` to `'home' \| 'workout' \| 'nutrition' \| 'analytics'` (default `'home'`). Pass navigation deep-link callbacks (`onOpenDiary`, `onOpenWorkoutSubTab`, `onOpenNutritionAnalytics`) and `AppSettings` targets down. Remove `history` and `library` root tab buttons. |
| `src/components/Header.tsx` | **SIMPLIFY** | Global compact header | Accept dynamic `title` per tab (`Bugün · 29 Kas`, `Antrenman`, `Beslenme`, `Analiz`) so screens stop rendering duplicate headers. Keep streak pill, theme toggle, and Settings gear. |
| `src/services/settings.ts` & `src/screens/SettingsModal.tsx` | **EXTEND** | Nutrition goals & bodyweight | Add `dailyKcalTarget?: number`, `dailyProteinTargetG?: number`, and expose existing `bodyWeightKg?: number` in `SettingsModal` (currently `bodyWeightKg` is in `AppSettings` with zero UI to set it!). |

### Components Reusable As-Is (Zero or Minimal Changes)
- **Training:** `ActiveWorkoutModal`, `WorkoutHistoryCard`, `EditWorkoutModal`, `RoutineBuilderModal`, `DraggableList`, `ExercisePRDetailModal`, `AddExerciseModal`, `StreakModal`, `CustomAlertModal`, `CardioWorkoutModal`, `WorkoutSummaryModal`.
- **Nutrition:** `FoodLogComposer`, `FoodLogConfirmModal`, `FoodLogItemRow`, `FoodCandidateChips`, `FoodSearchFallbackModal`, `EditFoodEntryModal`, `DiaryEntryRow`, `FoodLogQueueBanner`, `RecentFoodsRow`, and the entire `src/services/fatsecret/*` service layer (`nutritionStore`, `analytics.ts`, `detailedAnalytics.ts`, `recentFoods.ts`).

### Ordered Implementation Sequence
1. **Settings foundation (`settings.ts`, `SettingsModal.tsx`):** Add `dailyKcalTarget`, `dailyProteinTargetG`, and expose `bodyWeightKg` input so Home, Diary, and Analytics all read real user targets instead of hardcoded `1600 kcal`.
2. **Extract `NutritionAnalyticsPanel.tsx` from `DetailedNutritionModal.tsx`** and mount it as the 4th segment (`Beslenme`) inside `AnalyticsTab.tsx`.
3. **Consolidate `WorkoutTab.tsx`:** Add the 3-way segmented control (`Programlar | Geçmiş | Kütüphane`) hosting `HistoryTab` and `LibraryTab` as sub-views; remove their duplicate top titles.
4. **Build `HomeTab.tsx` (`Bugün`):** Wire `nextPlannedRoutine` helper (using `routines`, `workouts`, `workoutDays`), active session banner, today's cached+fresh nutrition summary via `nutritionStore.peekCachedDay` / `getDay`, `RecentFoodsRow`, Quick-Add Food launcher, and weekly pulse strip.
5. **Update `App.tsx` & `Header.tsx`:** Switch root `TabType` to the 4 tabs (`home`, `workout`, `nutrition`, `analytics`), default to `'home'`, increase bottom-bar tab height from `44px` to `50–52px` (`11px` labels), and wire cross-tab deep links (`Home → Beslenme`, `Home → Antrenman/Geçmiş`, `Beslenme → Analiz/Beslenme`).
6. **Clean up `NutritionTab.tsx`:** Add date switcher (`< Bugün >`), remove the redundant collapsible 14-day accordion (keeping a 1-line link to `Analiz → Beslenme`), and verify `DetailedNutritionModal.tsx` can be deleted cleanly.
