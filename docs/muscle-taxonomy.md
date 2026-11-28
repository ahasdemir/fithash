# Muscle taxonomy for FitHash (owner's spec)

Purpose: replace the coarse `MuscleCategory` as the basis for substitution matching.
Matching must happen on **primary sub-muscle overlap**, not on the broad group.
Not every group splits to the minimum — depth varies deliberately.

## Groups and sub-muscles

### Göğüs (chest)
- `upper-pec` — upper chest, clavicular head
- `mid-pec` — sternal head, the main mass (owner's "main pec")

Owner did not ask for a lower-pec split; keep two and treat lower as mid with a note.

### Omuz (shoulders)
- `front-delt` — anterior head
- `side-delt` — lateral head
- `rear-delt` — posterior head

Owner's call: **rear delt belongs to shoulders**, not back. It may also appear as a
secondary contributor on back movements, but its primary group is shoulders. This is
what makes `Face Pull` a shoulder movement and stops it being offered as a row swap.

### Sırt (back)
- `upper-traps` — upper trapezius
- `mid-traps` — middle trapezius
- `lower-traps` — lower trapezius
- `lats` — latissimus dorsi
- `rotator-cuff` — external/internal rotators, infraspinatus, subscapularis

Rear delts are cross-listed here as secondary only, never primary.

### Karın (abs)
- `abs` — single, not split (owner's call)

### Bacak (legs)
- `quads` — quadriceps
- `adductors` — inner thighs
- `hamstrings`
- `glutes`
- `calves` — gastrocnemius, soleus
- `tibialis` — anterior tibialis

### Kol (arms) — not specified by owner, needed for matching
- `biceps`
- `triceps`
- `forearms`

## Exercise → muscle mapping

Every exercise needs:
- `muscleGroup` (kept for filtering and UI grouping)
- `primaryMuscles: SubMuscle[]` — usually 1–2
- `secondaryMuscles: SubMuscle[]` — 0–3

Classification rules for the existing library (name keywords are the fallback, not the truth):
- Row variants (barbell row, T-bar, seated cable row, dumbbell row, chest-supported row) → primary `lats` + `mid-traps`
- Pulldown / pull-up / chin-up → primary `lats`, secondary `biceps`
- Face pull / reverse fly / rear-delt fly → primary `rear-delt`, secondary `mid-traps`
- Shrug → primary `upper-traps`
- Bench / incline press / fly → `mid-pec` or `upper-pec` depending on incline
- Overhead press → `front-delt`, secondary `side-delt`
- Lateral raise → `side-delt`
- Squat / leg press / hack squat → `quads`, secondary `glutes`
- Leg extension → `quads`
- RDL / leg curl / good morning → `hamstrings`, secondary `glutes`
- Hip thrust / glute bridge → `glutes`
- Calf raise → `calves`
- Tibialis raise → `tibialis`
- Adduction machine / Copenhagen → `adductors`

## Substitution rule derived from this

A candidate is a viable substitute only if it shares **at least one primary sub-muscle**
with the source. Same `muscleGroup` without primary overlap caps the score at 40 and the
candidate goes to the "Daha az uygun" section.

Worked examples that must hold:
- Seated Cable Row (`lats`, `mid-traps`) → Face Pull (`rear-delt`) : capped, low.
- Seated Cable Row → Lat Pulldown (`lats`) : viable, high.
- Bench Press (`mid-pec`) → Incline Press (`upper-pec`) : viable but not identical — both chest, different region; mid score.
- Leg Extension (`quads`) → Squat (`quads`, `glutes`) : viable.
- Leg Curl (`hamstrings`) → Leg Extension (`quads`) : capped, different sub-muscle.
