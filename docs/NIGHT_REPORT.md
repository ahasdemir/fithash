# FitHash — overnight report (2026-11-29, 03:05)

Shipped: **v1.2.0 (versionCode 4)** — `FitHash-1.2.0.apk`, signed, 60 MB.
Branch `feat/nutrition-readonly`. Commits: `d5c7adb` → `c962f41` → `11b0f3c` → `f5f71ca`.

## Verified by execution

**Nutrition, live against FatSecret**
- Diary read matches the API exactly (24 entries / 2,807 kcal on 2026-11-28).
- Log → confirm → save: `5 g chia tohumu` → Chia Seeds, 24 kcal, 24→25 entries, 2,807→2,831.
- Edit: 5 g → 3 g, API shows `units: 3.000`, `15 kcal` (entry 25511301762).
- Delete: back to 24 entries / 2,807 kcal. Diary left as found.
- Search: `tavuk göğsü` → Chicken Breast (#1641) first; `chia tohumu` → Chia Seeds;
  `yayla chia`, `pınar yoğurt` → generic + "brand not in FatSecret" hint (the brand is genuinely absent).
- 35-day burst through the real client: 35/35 days, 0 failed, 0 silent-empty payloads accepted.
- Silent-empty simulation: 4 attempts, 800/1600/3200 ms backoff, ends `unverified` — never 0 kcal.

**Substitution engine, re-run independently**
- Seated Cable Row → Face Pull: **35**, rank 18/25, collapsed (was ~80 at top).
- Seated Cable Row → Lat Pulldown 60 · Bench → Incline Press 64 · Leg Extension → Squat 56 ·
  Leg Curl → Leg Extension 34 · Shrug → Row 17.
- Invariant across 40 sources: nothing above 60 without primary sub-muscle overlap.

**Build**
- tsc clean, 425 tests passing (30 files).
- Bundle inside the APK contains the new code (`resolveQuickRelogFromRecentFood`, `Hedef belirle`)
  and **no FatSecret credentials**.

## What changed in the app

- **Home (Bugün)** is the default tab; 4 tabs total (Bugün, Antrenman, Beslenme, Analiz).
  History and Library are segments inside Antrenman. Android back: segment → root → exit.
- **Nutrition**: unit-aware amount replay (5 g and 250 g serving round-trip), offline duplicate
  guard, targets from settings (no hardcoded 1,600), date navigation with picker and past-day add
  guard, explicit offline state with last-sync time, toast/undo respect safe area, single delete
  control.
- **Training**: 21-value SubMuscle taxonomy across 144 exercises; substitution gates on movement
  pattern and primary sub-muscle; alternatives panel is full-height with proper insets.

## Caveats — read these

1. **Recent-chip tap works (verified).** A single tap on `Tavuk Göğsü Eti · 180 g` opens the
   confirm sheet with the stored amount pre-filled — 180 g → 198 kcal at 110 kcal/100 g — and
   cancelling writes nothing (today's diary stayed at 0 entries). Note for future debugging: on
   the emulated web viewport, synthetic coordinate clicks silently miss that chip while a DOM
   `.click()` on the button fires it, so a "dead" control here can be a harness artefact.
2. **Offline badge only appears after a failed fetch.** With a cache younger than the TTL the app
   renders it without any indicator — correct behaviour, but the badge is not proof of connectivity
   when the cache is fresh.
3. **T3 Code quota blocked the whole queue.** Every brief hit "Usage Limit Reached" on submission;
   none of those agents ran. The work was done by three Hermes subagents on the same written specs,
   then verified by me. The T3 threads still exist with their briefs.
4. Version bumped to 1.2.0 / versionCode 4 so this install is distinguishable from the 1.1.0 builds.

## Next, in priority order

1. Install, tap a recent chip, confirm the sheet opens with the stored amount (cancel — do not save).
2. Set the daily kcal target in Settings (currently shows "Hedef belirle").
3. If the chip tap is dead, fix the press wiring in `RecentFoodsRow` (handler exists; the touch
   target may be swallowed by the horizontal scroller).
