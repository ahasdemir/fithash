# FitHash — overnight report (draft, 2026-11-29 01:15)

Status: night in progress. T3 Code usage quota exhausted; four implementation briefs queued
behind an unattended dispatcher that resumes when the quota resets.

## Proven by execution (not by agent claims)

- Diary read path matches the FatSecret API exactly: 24 entries / 2,807 kcal on 2026-11-28.
- Log → confirm → save: `5 g chia tohumu` resolved to Chia Seeds (485 kcal/100 g) → 24 kcal,
  saved, count 24 → 25, totals 2,807 → 2,831.
- Edit amount: 5 g → 3 g in the sheet, saved, API shows `units: 3.000`, `15 kcal` on entry
  `25511301762`.
- Delete: long-press → confirm → 25 → 24 entries, 2,831 → 2,807 kcal. Diary returned to its
  pre-test state.
- 35-day burst pull through the real client: 35/35 days, 0 failed, 0 silent-empty payloads
  accepted, peak concurrency 2 with 300 ms stagger.
- Simulated silent-empty response (`{}`): 4 attempts, backoff 800/1600/3200 ms, ends as
  `unverified` — never a 0 kcal day.
- Search: `tavuk göğsü` → Chicken Breast (#1641) first; `chia tohumu` → Chia Seeds;
  `yayla chia` / `pınar yoğurt` → generic + honest "brand not in FatSecret" hint.
- Tests 365, tsc clean, proxy suite 31.
- APK builds with expo-secure-store autolinked; bundle verified to contain the new parser code
  and to contain no FatSecret credentials.

## Fixed by me, committed

- `d5c7adb` on-device OAuth1, hardened transport, augmented search, full logging UX.
- `f7a16ca` Turkish unit display labels (`unitDisplayLabel`), frictionless parser, research docs.
- `20abe00` 390px readability: recents chips wrap instead of truncating; quiet meal tab legible.

## Open defects found by live testing

1. Recent-food chips do not open the confirm sheet — `onQuickRelog` exists in the component but
   `NutritionTab` passes `onSelectFood`. Queued as `night-quick-relog-wire`.
2. From `docs/nutrition-ux-review.md` (blockers): recents replay loses the unit type (up to 100×
   under-log), offline replay duplicate guard never fires, hardcoded 1,600 kcal target,
   no date navigation, swallowed refresh errors. Queued as `night-fixes-blockers`.
3. Substitution engine: coarse `MuscleCategory` base score lets Face Pull score ~80 against
   Seated Cable Row. Taxonomy spec written; implementation queued as `night-muscle-taxonomy`.

## Queued T3 briefs (dispatcher: /tmp/t3night.py, state /tmp/t3night_state.json)

- `night-fixes-blockers` — sent, blocked on quota.
- `night-muscle-taxonomy` — sub-muscle model + rebuilt scoring.
- `night-navigation-home` — Home screen, 5 tabs → 4, history/library as segments.
- `night-android-audit` — safe areas, keyboard, back button, secure-store cold start, APK.
- `night-quick-relog-wire` — the wiring bug above.

## Not yet done

- Navigation rebuild, Android audit, taxonomy migration all still pending quota.
- No PR created yet for the "opinion" items (nav redesign, UX polish suggestions).
- APK re-build after the queued rounds land.
