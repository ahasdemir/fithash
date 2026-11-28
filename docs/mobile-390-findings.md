# Mobile layout findings — 390 × 844 (nutrition tab)

Observed live in the running web build with device metrics emulation (390 × 844, DPR 2).
These are visual defects only; data and behaviour were verified separately.

## 1. Bottom navigation overlaps content (blocker)
The diary list is clipped by the fixed tab bar. The scroll container has no bottom
padding equal to the tab bar height, so the last row sits under it and cannot be
reached. Repro: open Beslenme, scroll to the end of a meal with more than 6 rows.

Fix: measure the tab bar (safe-area inset + 56–64 px) and apply
`contentContainerStyle={{ paddingBottom: TAB_BAR_HEIGHT + insets.bottom + 16 }}`
to every scrollable tab screen, not just this one.

## 2. Header meta line is too long
`Bugün · 2026-11-28 · son güncelleme 23:53` is ~47 characters at 390 px and wraps
badly or crowds the right edge. Drop the date when it is today ("Bugün"), and move
"son güncelleme" into a compact chip near the totals or the refresh affordance.

## 3. Recents chips truncate the food name
`Altınbaşak Light Çiya Tohumlu ve Haşhaşlı Kraker · 0.4 p…` becomes
`Altınbaşak Light Çiya Tohumu…`. Two-line chips (max 2 lines, name + amount on the
second line) keep the brand readable; the amount is the part a user needs to confirm.

## 4. Macro boxes are cramped
`Karbonhidrat` does not fit comfortably in a third of 390 px. Either abbreviate to
`Karb` in the label while keeping the full word in the accessibility label, or stack
the three macros as rows with a small bar each.

## 5. Meal tabs are narrow
Four tabs (`Öğle`, `Akşam`, `Ara Öğün`, `Kahvaltı`) at ~90 px each. `Ara Öğün` and
`Kahvaltı` are visually tight. Prefer a horizontally scrollable segmented control,
or a 2×2 grid, or shorten to `Öğle / Akşam / Ara / Sabah` with full labels for a11y.
