# Sub-muscle taxonomy: research notes and design rules

Companion to `docs/muscle-taxonomy.md`. Purpose: justify the split, and state what the
anatomy actually supports so the substitution engine does not over-claim precision.

## What the anatomy says (verified)

| Group | Sub-parts | Distinct actions that justify the split | Source |
|---|---|---|---|
| Trapezius | superior (descending), middle (transverse), inferior (ascending) | Superior elevates and upwardly rotates the scapula; middle retracts; inferior depresses and upwardly rotates. Three regions, three functions — a shrug and a row are not interchangeable. | Wikipedia "Trapezius" (regions and actions), NCBI NBK518994 |
| Deltoid | anterior, lateral, posterior heads | Anterior flexes and internally rotates; lateral abducts; posterior extends and horizontally abducts. The posterior head also assists scapular retraction, which is why it can look like "back" work — but its primary joint action is at the shoulder. | Wikipedia "Deltoid muscle"; NCBI NBK537056 |
| Pectoralis major | clavicular head, sternocostal head | Clavicular head flexes the humerus; sternocostal head performs horizontal and vertical adduction, extension, internal rotation. Different fiber angles, different moment arms. | Wikipedia "Pectoralis major"; NCBI NBK525991 |
| Quadriceps | rectus femoris, vastus lateralis/medialis/intermedius | Knee extension, with rectus femoris also flexing the hip. Single functional group for matching purposes. | standard anatomy |
| Adductors | adductor longus/brevis/magnus, gracilis, pectineus | Hip adduction, with the magnus also extending. Functionally distinct from quads and hamstrings. | standard anatomy |
| Hamstrings | biceps femoris, semitendinosus, semimembranosus | Knee flexion + hip extension; biarticular. Distinct from glutes, which extend the hip without knee flexion. | standard anatomy |
| Glutes | maximus, medius, minimus | Extension/ER (maximus) vs abduction/stabilisation (medius/minimus). Treated as one group here. | standard anatomy |
| Calves | gastrocnemius, soleus | Plantarflexion, knee-flexed vs knee-extended bias. One group for matching. | standard anatomy |
| Tibialis anterior | single | Dorsiflexion + inversion — no other muscle in the library does this. | Wikipedia; NCBI NBK513304 |
| Abs | single | Trunk flexion/anti-extension. Owner's call: do not split. | — |

## What this implies for substitution matching

1. **Coarse category is the wrong key.** `Sırt` contains lats, three trapezius regions and
   the rotator cuff. Two lifts in that bucket can share no joint action at all.
2. **Primary sub-muscle overlap is the right gate.** Face Pull's primary is the posterior
   deltoid; Seated Cable Row's primaries are lats and middle trapezius. No overlap →
   not a substitute, regardless of equipment or resistance profile.
3. **Secondary overlap should not rescue a mismatch.** Lateral raises assist the middle
   deltoid, but they are not a row substitute. Secondary muscles only add a small bonus
   once the primary gate has passed.
4. **Regional specificity is real but should not be over-sold.** The anatomy supports
   splitting upper vs mid pec and front/side/rear delt. It does *not* support claiming that
   an incline press and a flat press are interchangeable at 90% — the same movement pattern
   with a different region should land mid-score, not top.

## Scoring model derived from this

Start at 0. Hard gates first, then additive evidence.

- Primary sub-muscle intersection required. None → cap 40, label "Farklı kas bölgesi",
  push into the collapsed "Daha az uygun" section.
- Same movement pattern adds 30; adjacent pattern (e.g. horizontal vs vertical pull) adds 12;
  different pattern caps the total at 35.
- Primary overlap adds 20 (full) or 10 (partial, one of two primaries).
- Same resistance profile +15, adjacent +5.
- Same equipment +10, same implement family +5.
- Lower axial load +10 when requested, equal +5.
- Secondary muscle overlap +5, max once.
- e1RM carry-over only when pattern matches and primary overlap is full.

Worked expectations (must hold in tests):
- Seated Cable Row → Face Pull: ≤ 40, not in top 3.
- Seated Cable Row → Lat Pulldown: 55–75.
- Bench Press → Incline Press: 60–80 (same pattern, different pec region).
- Bench Press → Cable Fly: 45–65 (same region, different pattern).
- Leg Extension → Squat: 55–75 (shared quads primary, different pattern).
- Leg Curl → Leg Extension: ≤ 40 (hamstrings vs quads).

## Honest limits

FatSecret-style data has no muscle metadata, so classification is keyword-driven and will
misclassify unusual exercise names. Every exercise must therefore carry an explicit
`primaryMuscles` field that can be edited; the classifier is a seed, not the authority.
Unmapped exercises get `UNKNOWN` and are excluded from substitution rather than guessed.
