#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseDescription } from './parser.mjs';
import { loadAliases, mapTurkishToEnglish, DEFAULT_ALIASES_PATH } from './aliases.mjs';
import { loadConfig, searchFoods, getFoodV4, DEFAULT_CONFIG_PATH } from './fatsecret.mjs';
import { parseCsv, evaluateRow, summarizeResults } from './evaluator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SAMPLE_CSV = path.join(__dirname, 'sample-diary.csv');

function printHelp() {
  console.log(`Usage: node tools/nutrition-spike/cli.mjs [options]

Measure how often Turkish meal descriptions resolve to the right FatSecret food entry.
Strictly READ-ONLY against FatSecret (foods.search + food.get.v4).

Options:
  --csv <path>       Path to diary CSV (columns: date,meal,description,kcal,protein_g,carbs_g,fat_g)
                     Defaults to built-in 30-row sample (${DEFAULT_SAMPLE_CSV})
  --aliases <path>   Path to Turkish->English alias JSON (default: aliases.tr.json)
  --config <path>    Path to FatSecret OAuth1 config JSON (default: ~/.config/fatsecret/config.json)
  --limit <n>        Only run the first N rows
  --delay-ms <n>     Delay between API queries in ms (default: 100)
  --json             Emit full JSON report instead of formatted table
  --help, -h         Show this help
`);
}

function truncate(str, max) {
  const s = String(str ?? '');
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

function pad(str, width, alignRight = false) {
  const s = String(str ?? '');
  if (s.length >= width) return s;
  const diff = width - s.length;
  return alignRight ? ' '.repeat(diff) + s : s + ' '.repeat(diff);
}

function formatKcalPair(r) {
  const exp = r.expectedKcalPer100g != null
    ? `${Math.round(r.expectedKcalPer100g)}${r.expectedSource.startsWith('serving_est') ? '*' : ''}`
    : 'n/a';
  const got = r.gotKcalPer100g != null ? `${Math.round(r.gotKcalPer100g)}` : 'n/a';
  const diff = Number.isFinite(r.kcalDiffPct)
    ? ` (${r.kcalDiffPct >= 0 ? '+' : ''}${Math.round(r.kcalDiffPct)}%)`
    : '';
  return `${exp} vs ${got}${diff}`;
}

function printReport(results, summary, csvSource) {
  console.log(`\nFatSecret Turkish Meal Match Measurement`);
  console.log(`Source: ${csvSource} (${results.length} rows)`);
  console.log(`Note: * on expected kcal/100g indicates estimate derived from matched serving weight (no explicit grams in description).\n`);

  const cols = [
    { key: 'idx', title: '#', width: 3, right: true },
    { key: 'cat', title: 'Type', width: 7, right: false },
    { key: 'desc', title: 'Description', width: 34, right: false },
    { key: 'query', title: 'Query', width: 26, right: false },
    { key: 'chosen', title: 'Chosen Food', width: 30, right: false },
    { key: 'kcal', title: 'Exp vs Got kcal/100g', width: 22, right: false },
    { key: 'verdict', title: 'Verdict', width: 17, right: false },
  ];

  const headerLine = cols.map((c) => pad(c.title, c.width, c.right)).join(' | ');
  const sepLine = cols.map((c) => '-'.repeat(c.width)).join('-+-');
  console.log(headerLine);
  console.log(sepLine);

  for (const r of results) {
    const rowData = {
      idx: String(r.rowIndex),
      cat: r.category === 'branded' ? 'branded' : 'generic',
      desc: truncate(r.description, cols[2].width),
      query: truncate(r.query, cols[3].width),
      chosen: truncate(r.chosenFood, cols[4].width),
      kcal: truncate(formatKcalPair(r), cols[5].width),
      verdict: `${r.verdict} (${r.matchReason})`,
    };
    console.log(cols.map((c) => pad(rowData[c.key], c.width, c.right)).join(' | '));
  }

  console.log('\n=== Summary ===');
  console.log(
    `Overall match rate:       ${summary.overall.matched}/${summary.overall.total} (${summary.overall.pct}%)` +
      `  [kcal+word: ${summary.overall.bothMatched}, kcal-only: ${summary.overall.kcalOnlyMatched}, word-only: ${summary.overall.wordOnlyMatched}]`,
  );
  console.log(
    `Branded products:         ${summary.split.branded.matched}/${summary.split.branded.total} (${summary.split.branded.pct}%)`,
  );
  console.log(
    `Generic / home dishes:    ${summary.split.generic.matched}/${summary.split.generic.total} (${summary.split.generic.pct}%)`,
  );

  console.log('\n=== Five Worst Rows ===');
  summary.worstFive.forEach((r, i) => {
    console.log(
      `${i + 1}. [${r.verdict}/${r.matchReason}] "${r.description}" -> query="${r.query}" -> chosen="${r.chosenFood}" | kcal/100g: ${formatKcalPair(r)}`,
    );
  });

  if (summary.suggestedAliases.length > 0) {
    console.log('\n=== Unmatched Tokens from Weak/Missed Rows (Candidate Next Aliases) ===');
    summary.suggestedAliases.slice(0, 12).forEach((s) => {
      console.log(`- "${s.token}" (examples: ${s.examples.join('; ')})`);
    });
  }
  console.log('');
}

async function sleep(ms) {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const { values } = parseArgs({
    options: {
      csv: { type: 'string' },
      aliases: { type: 'string' },
      config: { type: 'string' },
      limit: { type: 'string' },
      'delay-ms': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const csvPath = values.csv ? path.resolve(values.csv) : DEFAULT_SAMPLE_CSV;
  const aliasesPath = values.aliases ? path.resolve(values.aliases) : DEFAULT_ALIASES_PATH;
  const configPath = values.config || DEFAULT_CONFIG_PATH;
  const delayMs = values['delay-ms'] != null ? Number(values['delay-ms']) : 100;
  const limit = values.limit != null ? Number(values.limit) : null;

  if (!fs.existsSync(csvPath)) {
    console.error(`CSV file not found: ${csvPath}`);
    process.exit(1);
  }

  const csvText = fs.readFileSync(csvPath, 'utf8');
  let rows = parseCsv(csvText);
  if (rows.length === 0) {
    console.error(`No diary rows found in ${csvPath}`);
    process.exit(1);
  }
  if (limit != null && Number.isFinite(limit) && limit > 0) {
    rows = rows.slice(0, limit);
  }

  const aliases = loadAliases(aliasesPath);
  const config = loadConfig(configPath);

  const results = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const parsed = parseDescription(row.description);
    const mapped = mapTurkishToEnglish(parsed.foodName, aliases, {
      matchedBrand: parsed.matchedBrand,
    });

    let searchHits = [];
    let foodDetail = null;
    let error = null;

    try {
      searchHits = await searchFoods(mapped.query, config, { maxResults: 5 });
      if (searchHits.length > 0) {
        foodDetail = await getFoodV4(searchHits[0].foodId, config);
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }

    const evaluated = evaluateRow({ row, parsed, mapped, searchHits, foodDetail, error });
    results.push(evaluated);

    if (i < rows.length - 1 && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  const summary = summarizeResults(results);

  if (values.json) {
    console.log(JSON.stringify({ source: csvPath, summary, results }, null, 2));
  } else {
    printReport(results, summary, values.csv ? csvPath : `built-in sample (${path.basename(csvPath)})`);
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
