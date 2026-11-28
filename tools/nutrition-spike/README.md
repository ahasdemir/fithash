# Nutrition Parse & FatSecret Match Spike

Standalone CLI measurement tool answering: **how often can a Turkish meal description be turned into the right FatSecret food entry?**

Strictly **READ-ONLY** against FatSecret (`foods.search` max 5 + `food.get.v4` on the top hit). Never creates or deletes diary entries.

## Usage

Run against the built-in 30-row Turkish diary sample:

```bash
node tools/nutrition-spike/cli.mjs
```

Run against a custom CSV (`date,meal,description,kcal,protein_g,carbs_g,fat_g`):

```bash
node tools/nutrition-spike/cli.mjs --csv /path/to/diary.csv
```

Other flags:

- `--aliases <path>` — override `aliases.tr.json`
- `--config <path>` — override `~/.config/fatsecret/config.json`
- `--limit <n>` — evaluate only the first `n` rows
- `--delay-ms <n>` — delay between queries (default `100`)
- `--json` — print machine-readable JSON report

Run unit tests:

```bash
node --test tools/nutrition-spike/tests/*.test.mjs
```
