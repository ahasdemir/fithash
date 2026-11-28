import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SilentEmptyDiaryError,
  mapDiaryResponse,
  mapFoodDetailResponse,
  mapFoodEntryCreateResponse,
  mapFoodEntryDeleteResponse,
  mapSearchResponse,
} from '../src/mappers.js';

describe('mappers (FatSecret XML-to-JSON response normalization)', () => {
  it('maps multi-entry diary payloads and computes macro totals', () => {
    const result = mapDiaryResponse(
      {
        food_entries: {
          food_entry: [
            {
              food_entry_id: '101',
              food_id: '33691',
              serving_id: '3092',
              food_entry_name: 'Chicken Breast',
              food_entry_description: '200 g',
              meal: 'lunch',
              number_of_units: '200.00',
              calories: '330',
              protein: '62.04',
              carbohydrate: '0.00',
              fat: '7.14',
              date_int: '20785',
            },
            {
              food_entry_id: '102',
              food_id: '4500',
              serving_id: '900',
              food_entry_name: 'Rolled Oats',
              food_entry_description: '80 g',
              meal: 'breakfast',
              number_of_units: '80',
              calories: '304',
              protein: '10.6',
              carbohydrate: '54.4',
              fat: '5.2',
              date_int: '20785',
            },
            // Malformed entry with empty food_entry_id must be filtered out
            {
              food_entry_id: '',
              food_id: '9999',
              food_entry_name: 'Ghost Entry',
              calories: '500',
            },
          ],
        },
      },
      '2026-11-28',
      20785
    );

    assert.equal(result.date, '2026-11-28');
    assert.equal(result.epochDay, 20785);
    assert.equal(result.entries.length, 2);
    assert.equal(result.entries[0].meal, 'Lunch');
    assert.equal(result.entries[0].calories, 330);
    assert.deepEqual(result.totals, {
      kcal: 634,
      protein: 72.6,
      carbs: 54.4,
      fat: 12.3,
      fiber: 0,
      sodium: 0,
    });
  });

  it('normalizes single-object food_entry and empty diary payloads', () => {
    const single = mapDiaryResponse(
      {
        food_entries: {
          food_entry: {
            food_entry_id: '555',
            food_id: '12',
            serving_id: '34',
            food_entry_name: 'Eggs',
            food_entry_description: '3 large',
            meal: 'Breakfast',
            number_of_units: '3',
            calories: '216',
            protein: '18.8',
            carbohydrate: '1.1',
            fat: '14.3',
            date_int: '20785',
          },
        },
      },
      '2026-11-28',
      20785
    );

    assert.equal(single.entries.length, 1);
    assert.equal(single.entries[0].food_entry_id, '555');
    assert.deepEqual(single.totals, { kcal: 216, protein: 18.8, carbs: 1.1, fat: 14.3, fiber: 0, sodium: 0 });

    const empty = mapDiaryResponse({ food_entries: null }, '2026-11-28', 20785);
    assert.deepEqual(empty.entries, []);
    assert.deepEqual(empty.totals, { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sodium: 0 });
  });

  it('rejects silent-empty throttle payloads missing the food_entries key', () => {
    assert.throws(
      () => mapDiaryResponse({}, '2026-11-28', 20785),
      (err: unknown) => err instanceof SilentEmptyDiaryError
    );
    assert.throws(
      () => mapDiaryResponse(null as unknown as Record<string, unknown>, '2026-11-28', 20785),
      (err: unknown) => err instanceof SilentEmptyDiaryError
    );
  });

  it('maps search payloads (single object, array, branded vs generic, limit)', () => {
    const single = mapSearchResponse(
      {
        foods: {
          food: {
            food_id: '33691',
            food_name: 'Chicken Breast',
            food_type: 'Generic',
            food_description:
              'Per 100g - Calories: 165kcal |\n Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g',
          },
        },
      },
      'chicken breast',
      8
    );

    assert.equal(single.results.length, 1);
    assert.deepEqual(single.results[0], {
      food_id: '33691',
      name: 'Chicken Breast',
      brand: null,
      food_type: 'Generic',
      description: 'Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g',
    });

    const branded = mapSearchResponse(
      {
        foods: {
          food: [
            {
              food_id: '1',
              food_name: 'Whole Milk',
              brand_name: 'Pinar',
              food_type: 'Brand',
              food_description: 'Per 100ml - Calories: 60kcal',
            },
            {
              food_id: '2',
              food_name: 'Skim Milk',
              brand_name: 'Sutas',
              food_type: 'Brand',
              food_description: 'Per 100ml - Calories: 35kcal',
            },
          ],
        },
      },
      'milk',
      1
    );

    assert.equal(branded.results.length, 1);
    assert.equal(branded.results[0].brand, 'Pinar');
  });

  it('maps food.get detail response including single-serving, multi-serving, and unit hints', () => {
    const food = mapFoodDetailResponse({
      food: {
        food_id: '33691',
        food_name: 'Chicken Breast',
        food_type: 'Generic',
        servings: {
          serving: [
            {
              serving_id: '3092',
              serving_description: '100 g',
              measurement_description: 'g',
              number_of_units: '100.000',
              metric_serving_amount: '100.000',
              metric_serving_unit: 'g',
              calories: '165',
              protein: '31.02',
              carbohydrate: '0',
              fat: '3.57',
            },
            {
              serving_id: '3093',
              serving_description: '1 cup, chopped',
              measurement_description: 'cup',
              number_of_units: '1.000',
              metric_serving_amount: '140.000',
              metric_serving_unit: 'g',
              calories: '231',
              protein: '43.43',
              carbohydrate: '0',
              fat: '5.00',
            },
          ],
        },
      },
    });

    assert.equal(food.food_id, '33691');
    assert.equal(food.servings.length, 2);
    assert.deepEqual(food.servings[0], {
      serving_id: '3092',
      description: '100 g',
      measurement_description: 'g',
      number_of_units: 100,
      metric_serving_amount: 100,
      metric_serving_unit: 'g',
      kcal: 165,
      macros: {
        protein: 31.02,
        carbs: 0,
        fat: 3.57,
      },
      is_gram_based: true,
      is_ml_based: false,
      grams_per_unit: 1,
      supports_grams: true,
    });
    assert.equal(food.servings[1].is_gram_based, false);
    assert.equal(food.servings[1].grams_per_unit, 140);
    assert.equal(food.servings[1].supports_grams, true);
  });

  it('extracts food_entry_id and validates food_entry.delete payloads', () => {
    assert.equal(mapFoodEntryCreateResponse({ food_entry_id: { value: '987654' } }), '987654');
    assert.equal(mapFoodEntryCreateResponse({ food_entry_id: '123456' }), '123456');
    assert.equal(mapFoodEntryCreateResponse({ food_entry_id: 777 }), '777');
    assert.throws(() => mapFoodEntryCreateResponse({}), /food_entry_id/);

    assert.equal(mapFoodEntryDeleteResponse({ success: { value: '1' } }), true);
    assert.equal(mapFoodEntryDeleteResponse({ success: '1' }), true);
    assert.throws(() => mapFoodEntryDeleteResponse({ success: { value: '0' } }), /confirm deletion/);
  });
});
