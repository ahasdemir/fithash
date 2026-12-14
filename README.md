# FitHash 🏋️

**A local-first strength and nutrition tracker with a real progressive-overload engine — no account required for training, no cloud for your data.**

FitHash is built for lifters who care about the numbers: autoregulated load progression, RIR-based effort tracking, muscle recovery modelling and volume landmarks, with training data stored on the device. A native **Wear OS** companion handles set logging and rest timers from the wrist, and **Health Connect** receives the sessions afterwards. The **Beslenme** tab adds a food diary backed by FatSecret — signed on-device — plus free-text meal logging through a vision-capable language model.

![React Native](https://img.shields.io/badge/React_Native-0.86-61DAFB?logo=react&logoColor=white)
![Expo](https://img.shields.io/badge/Expo-SDK_57-000020?logo=expo&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Wear OS](https://img.shields.io/badge/Wear_OS-Compose-4285F4)
![Tests](https://img.shields.io/badge/tests-464_passing-3F7D58)
![License](https://img.shields.io/badge/license-MIT-green)

---

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/workout.jpg" width="420" alt="Workout tab" /><br /><sub><b>Workout</b> — quick start, routines, drag to reorder</sub></td>
    <td align="center"><img src="docs/screenshots/active-workout.jpg" width="420" alt="Active workout" /><br /><sub><b>Active session</b> — sets, kg, reps, RIR</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/analytics.jpg" width="420" alt="Analytics" /><br /><sub><b>Analytics</b> — volume, splits, recovery</sub></td>
    <td align="center"><img src="docs/screenshots/history.jpg" width="420" alt="History" /><br /><sub><b>History</b> — every session, editable</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/muscles.jpg" width="420" alt="Muscle recovery" /><br /><sub><b>Recovery</b> — readiness &amp; weekly set targets</sub></td>
    <td align="center"><img src="docs/screenshots/library.jpg" width="420" alt="Library" /><br /><sub><b>Library</b> — 144 exercises, PRs &amp; filters</sub></td>
  </tr>
</table>

<sub>All screenshots are 1600×900 (16:9). The app screen is shown crisp over a blurred copy of itself; UI captured at a 390×844 viewport with eight weeks of demo training data.</sub>

---

## What makes it different

Most trackers log what you did. FitHash decides **what you should do next** — and shows its reasoning.

* **Autoregulated progression** — `calculateSmartAutoregulatedOverload` turns your last performance plus RIR into a concrete target for the next set, instead of a fixed "+2.5 kg every week".
* **Hypertrophy-aware rep brackets** — suggested loads respect the rep range you're training in (`getHypertrophyRepBracket`, `calculateLoadIncrement`), so a 5-rep strength set and a 15-rep pump set progress differently.
* **Plateau detection & deloads** — `detectPlateauAndDeload` flags stalled lifts and proposes backing off before you grind yourself into the ground.
* **e1RM from autoregulated data** — `calculateAutoregulatedE1RM` estimates your max from the RIR-adjusted set, not just raw weight × reps.
* **Volume landmarks per muscle** — `evaluateWeeklyMuscleVolumeLandmarks` tracks weekly sets against MEV/MAV-style landmarks and reports what is under- or over-trained.
* **Recovery modelling** — `muscleRecoveryService` applies a Hill-curve recovery estimate per muscle group, feeding the recovery heatmap so you can see what is ready today.
* **Local coach summary** — `generateLocalCoachAnalysis` writes the plain-language read on your week, computed on-device.
* **Biomechanical substitution** — `exerciseSubstitutionService` suggests alternatives by movement pattern, equipment and biomechanical profile when a machine is taken.
* **Nutrition that writes to the same day twice-checked** — the diary is re-read after every write, so what you see is what FatSecret actually stored, not an optimistic local copy.

---

## Features

**Training**
* Session logging with kg, reps, RIR, warm-up sets and per-exercise rest timers
* Routine builder with drag-and-drop exercise ordering, superset-friendly grouping and free sessions
* In-workout exercise swap, add/remove sets, automatic PR detection
* Rest timer notifications that survive backgrounding, mirrored to the watch

**Nutrition**
* **FatSecret diary** — daily kcal and macros, per-meal breakdown, editable entries; OAuth 1.0a request signing happens **on the device** (`src/services/fatsecret/oauth1.ts`), with credentials in `expo-secure-store`
* **Free-text logging with AI** — type "150 g tavuk göğsü, bir kase yoğurt" and a Gemini model returns `{food_name, grams, confidence, cooking_state}`; items resolve against the FatSecret catalogue and write through the same confirm sheet, duplicate guard and idempotency path as manual entry
* **Deterministic parser first, model second** — a local parser handles the common phrasing for free; the model is the escalation and the UI states which path produced the items
* **Turkish-first search layer** — folded diacritics, a curated TR→EN alias map, cooked/raw distinction (`Çiğ` / `Pişmiş`) and portion units (`yemek kaşığı`, `bardak`, `dilim`)
* **Targets and day navigation** — daily kcal/protein targets from Settings, per-day cache, month picker and guarded edits on past days

**Analysis**
* SVG strength and volume progression charts (no chart-library bloat)
* Per-muscle weekly volume against landmarks, muscle-frequency and split breakdowns
* Recovery heatmap, streak tracking and weekly target history
* One-rep-max widget and per-exercise PR detail sheets

**Ecosystem**
* **Wear OS companion** (`android/wear`, Jetpack Compose for Wear) — standalone set logging, heart rate during sets, rest timer control, and a documented phone↔watch sync contract (`docs/WEAR_SYNC_PROTOCOL.md`)
* **Health Connect** — writes completed sessions, calories, heart rate and steps
* **Backup** — one-tap full JSON export/import of workouts, routines, PRs and settings
* **Themes** — dark (Zinc) and light (Swiss daylight) palettes designed at the token level

**Privacy**
Training data lives in `AsyncStorage` on the phone; there is no backend, no login and no analytics SDK. Nutrition is the one deliberate exception: the diary is hosted by FatSecret, because it is the source of the food numbers, and the app talks to it directly with keys you own. The AI key is stored in the device keystore, never compiled into the APK — an unconfigured install simply falls back to the local parser.

---

## Tech stack

| Layer | Choice |
|---|---|
| Framework | React Native 0.86 + Expo SDK 57 |
| Language | TypeScript 5.x |
| UI/graphics | React Native SVG, Expo Vector Icons, `expo-linear-gradient` |
| Storage | `@react-native-async-storage/async-storage`, `expo-secure-store` for credentials |
| Health | `react-native-health-connect` |
| Notifications | `expo-notifications` |
| Nutrition | FatSecret Platform API (OAuth 1.0a, on-device), Gemini `generateContent` for free-text parsing |
| Wearable | Native Android module, Jetpack Compose for Wear OS |
| Build | Gradle 9.x, compileSdk/targetSdk 36 |
| Tests | Vitest (33 files, 464 tests) |

---

## Getting started

**Prerequisites:** Node 20+, npm, Android Studio with SDK 36 (for native builds), JDK 17+.

```bash
git clone git@github.com:ahasdemir/fithash.git
cd fithash
npm install
npm start          # Metro bundler
npm run android    # device or emulator
npm run web        # browser build (used for UI work)
```

Nutrition needs two things that are entered at runtime, never baked into the build: FatSecret consumer key/secret + OAuth PIN in **Ayarlar → Beslenme**, and a Gemini API key in **Ayarlar → AI**. Without them the tab still opens, the diary falls back to the parser and the AI path is skipped with a visible reason.

### Build a release APK

```bash
cd android
./gradlew assembleRelease
# android/app/build/outputs/apk/release/app-release.apk
```

> The release variant is currently signed with the **debug keystore**, so it installs over an existing build but is not Play-Store ready. Swap in a real keystore before publishing.

### Tests

```bash
npx vitest run     # 33 files / 464 tests
npx tsc --noEmit   # type check
```

---

## Project structure

```
fithash/
├── App.tsx                    # Root: 4 tabs, active session, settings modals
├── src/
│   ├── components/            # Charts, modals, drag list, rest timer, diary rows
│   ├── screens/               # Bugün / Antrenman / Beslenme / Analiz + Settings
│   ├── services/
│   │   ├── progressionEngine.ts        # e1RM, overload, deload, landmarks, coach
│   │   ├── muscleRecoveryService.ts    # Hill-curve recovery model
│   │   ├── exerciseSubstitutionService.ts
│   │   ├── fatsecret/                  # OAuth1 signer, client, resolver, parser, queue
│   │   ├── ai/                         # Gemini text parsing, key store, meal submit
│   │   ├── healthConnectService.ts
│   │   ├── wearSyncService.ts
│   │   ├── notifications.ts
│   │   └── storage.ts                  # AsyncStorage schema + backup
│   ├── data/exerciseLibrary.ts         # Exercise DB with biomechanical tags
│   ├── constants/fatsecret.ts          # Proxy/dev fallbacks, alias defaults
│   ├── types/fitness.ts                # Session, set, routine, PR schemas
│   ├── theme/                          # Token-based dark/light palettes
│   └── utils/dragReorder.ts            # Reorder maths for the drag list
├── android/
│   ├── app/                   # React Native host
│   └── wear/                  # Wear OS companion module
├── nutrition-proxy/           # Optional FatSecret relay (off by default, port 8790)
├── docs/                      # Specs + evidence base: wear sync, biomechanics, migration
└── tests/                     # Vitest suites
```

---

## Design notes

* **One source of truth for training maths.** Progression, deload and volume logic live in `services/progressionEngine.ts` as pure functions, so they are testable and shared by the UI and the coach summary.
* **The model returns portions, never calories.** The AI contract is `{food_name, grams, confidence, cooking_state}`; FatSecret's `food_id + serving_id` stays the only source of nutrition numbers, which prevents a second ledger that drifts from the diary.
* **One write path.** Manual entries, re-logs and AI-parsed meals all go through the same confirm sheet, duplicate guard and idempotency key — so the day can be re-read and trusted after any of them.
* **The UI is Turkish.** Exercise names stay in their original form; the chrome is localised for the target user.
* **Specs before code.** `docs/` holds the wear-sync protocol, the hypertrophy/autoregulation model, the muscle taxonomy and the SDK 57 migration report the services implement.
* **Evidence before claims.** `docs/EXERCISE_SCIENCE_RESEARCH.md` grades the evidence behind every training rule the app encodes (A–D), audits the shipped implementation against it, and lists where the product asserts more precision than the literature supports.
* **No chart library.** Charts are hand-built SVG components using theme tokens, which keeps the bundle small and the visual language consistent.

---

## Roadmap

* Photo-based meal logging (vision on a plate is last on purpose: portion error runs 20–40%)
* Barcode scanning for packaged foods
* Local Turkish food table for dishes FatSecret does not carry (`ekmek`, `mercimek çorbası`)
* Exercise media (form clips) with a local cache
* Per-muscle mesocycle planner built on the volume-landmark service

---

## License

MIT — personal project, issues and pull requests welcome.

**Author:** Ahmet Hasdemir · [GitHub](https://github.com/ahasdemir)
