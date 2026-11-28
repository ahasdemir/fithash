import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDescription } from '../parser.mjs';
import { loadAliases, mapTurkishToEnglish } from '../aliases.mjs';
import { parseCsv, extractGotKcalPer100g, evaluateRow } from '../evaluator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('parseDescription handles N g, N serving, fractions, parentheticals, and sizes', () => {
  const r1 = parseDescription('180 g Tavuk Göğsü');
  assert.equal(r1.grams, 180);
  assert.equal(r1.foodName, 'Tavuk Göğsü');
  assert.equal(r1.category, 'generic');

  const r2 = parseDescription('0.7 serving Aly Tortilla Meksika Usulü');
  assert.equal(r2.grams, null);
  assert.equal(r2.count, 0.7);
  assert.equal(r2.unit, 'serving');
  assert.equal(r2.foodName, 'Aly Tortilla Meksika Usulü');
  assert.equal(r2.category, 'branded');

  const r3 = parseDescription('1 1/2 porsiyons (200 g) Moğol İşi Tavuk');
  assert.equal(r3.count, 1.5);
  assert.equal(r3.unit, 'porsiyon');
  assert.equal(r3.gramsPerUnit, 200);
  assert.equal(r3.grams, 300);
  assert.equal(r3.foodName, 'Moğol İşi Tavuk');

  const r4 = parseDescription('2 servings Popeyes Tenders');
  assert.equal(r4.count, 2);
  assert.equal(r4.unit, 'serving');
  assert.equal(r4.foodName, 'Popeyes Tenders');
  assert.equal(r4.category, 'branded');

  const r5 = parseDescription('2 medium Yumurta');
  assert.equal(r5.count, 2);
  assert.equal(r5.unit, 'medium');
  assert.equal(r5.foodName, 'Yumurta');

  const r6 = parseDescription('1 paket (36 g) Ülker Çikolatalı Gofret');
  assert.equal(r6.count, 1);
  assert.equal(r6.grams, 36);
  assert.equal(r6.category, 'branded');
});

test('aliases.tr.json has 40+ entries including all required Turkish staples', () => {
  const aliases = loadAliases(path.join(rootDir, 'aliases.tr.json'));
  assert.ok(aliases.length >= 40, `Expected 40+ aliases, got ${aliases.length}`);

  const keys = new Set(aliases.map((a) => a.tr));
  const required = [
    'tavuk', 'piliç', 'yoğurt', 'pirinç', 'pilav', 'nohut', 'mercimek', 'yumurta',
    'peynir', 'ekmek', 'simit', 'döner', 'köfte', 'balık', 'somon', 'hamsi',
    'makarna', 'bulgur', 'yulaf', 'patates', 'domates', 'salatalık', 'biber',
    'elma', 'muz', 'çikolata', 'cips', 'kola', 'bira', 'ayçekirdeği', 'fıstık',
    'leblebi', 'mezgit', 'tortilla',
  ];
  for (const key of required) {
    assert.ok(keys.has(key), `Missing required alias key: ${key}`);
  }
});

test('mapTurkishToEnglish translates phrases longest-first and handles Turkish casing', () => {
  const aliases = loadAliases(path.join(rootDir, 'aliases.tr.json'));

  assert.equal(mapTurkishToEnglish('Tavuk Göğsü', aliases).query, 'chicken breast');
  assert.equal(mapTurkishToEnglish('Haşlanmış Nohut', aliases).query, 'boiled chickpeas');
  assert.equal(mapTurkishToEnglish('Moğol İşi Tavuk', aliases).query, 'mongolian chicken');
  assert.equal(mapTurkishToEnglish('Kızarmış Unlu veya Ekmekli Mezgit', aliases).query, 'fried breaded whiting fish');
  assert.equal(mapTurkishToEnglish('Ev Yapımı Yoğurt', aliases).query, 'plain yogurt');
  assert.equal(mapTurkishToEnglish('Popeyes Tenders', aliases, { matchedBrand: 'popeyes' }).query, 'popeyes tenders');
});

test('sample-diary.csv parses into 30 valid rows', () => {
  const csv = fs.readFileSync(path.join(rootDir, 'sample-diary.csv'), 'utf8');
  const rows = parseCsv(csv);
  assert.equal(rows.length, 30);
  for (const r of rows) {
    assert.ok(r.description.length > 0);
    assert.ok(Number.isFinite(r.kcal) && r.kcal >= 0);
  }
});

test('evaluateRow matches on +/-25% kcal OR shared content word and prints both numbers', () => {
  const aliases = loadAliases(path.join(rootDir, 'aliases.tr.json'));
  const row = {
    rowIndex: 1,
    date: '2026-11-18',
    meal: 'Lunch',
    description: '180 g Tavuk Göğsü',
    kcal: 297,
    protein_g: 55.8,
    carbs_g: 0,
    fat_g: 6.5,
  };
  const parsed = parseDescription(row.description);
  const mapped = mapTurkishToEnglish(parsed.foodName, aliases);

  const foodDetail = {
    foodId: '1641',
    name: 'Chicken Breast',
    brandName: null,
    foodType: 'Generic',
    servings: [
      { description: '100 g', measurementDescription: 'g', metricAmount: 100, metricUnit: 'g', calories: 195 },
    ],
  };

  assert.equal(extractGotKcalPer100g(foodDetail), 195);

  const ev = evaluateRow({
    row,
    parsed,
    mapped,
    searchHits: [{ foodId: '1641', name: 'Chicken Breast', foodType: 'Generic' }],
    foodDetail,
  });

  assert.equal(ev.expectedKcalPer100g, 165);
  assert.equal(ev.gotKcalPer100g, 195);
  assert.equal(ev.kcalMatch, true);
  assert.equal(ev.wordMatch, true);
  assert.equal(ev.verdict, 'MATCH');
});
