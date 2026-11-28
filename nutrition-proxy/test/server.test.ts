import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createFatSecretClient } from '../src/fatsecret.js';
import { percentEncode } from '../src/oauth1.js';
import { createProxyServer, type ProxyServerOptions } from '../src/server.js';

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

const TEST_CREDENTIALS = {
  consumerKey: 'test_consumer_key_123',
  consumerSecret: 'SUPER_SECRET_CONSUMER_VALUE_XYZ!',
  token: 'test_oauth_token_456',
  tokenSecret: 'SUPER_SECRET_TOKEN_VALUE_ABC!',
};

async function withServer(
  handler: (call: RecordedCall) => Response | Promise<Response>,
  run: (baseUrl: string, calls: RecordedCall[]) => Promise<void>,
  serverOptions: Partial<Omit<ProxyServerOptions, 'client'>> = {}
): Promise<void> {
  const calls: RecordedCall[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const call: RecordedCall = { url, method, headers, body };
    calls.push(call);
    return handler(call);
  };

  const client = createFatSecretClient({
    apiUrl: 'https://platform.fatsecret.com/rest/server.api',
    credentials: TEST_CREDENTIALS,
    fetchFn: mockFetch,
  });

  const server = createProxyServer({ client, ...serverOptions });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`, calls);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('HTTP proxy server endpoints & error handling', () => {
  it('GET /health returns { ok: true } without wildcard CORS header', async () => {
    await withServer(
      () => jsonResponse({}),
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/health`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('access-control-allow-origin'), null);
        assert.deepEqual(await res.json(), { ok: true });
        assert.equal(calls.length, 0);
      }
    );
  });

  it('enforces Bearer PROXY_API_KEY on all routes except GET /health', async () => {
    await withServer(
      () => jsonResponse({ food_entries: null }),
      async (baseUrl) => {
        // /health remains open
        const health = await fetch(`${baseUrl}/health`);
        assert.equal(health.status, 200);

        // Missing auth -> 401
        const noAuth = await fetch(`${baseUrl}/diary?date=2026-11-28`);
        assert.equal(noAuth.status, 401);

        // Wrong auth -> 401
        const badAuth = await fetch(`${baseUrl}/diary?date=2026-11-28`, {
          headers: { Authorization: 'Bearer wrong-key' },
        });
        assert.equal(badAuth.status, 401);

        // Valid auth -> 200
        const okAuth = await fetch(`${baseUrl}/diary?date=2026-11-28`, {
          headers: { Authorization: 'Bearer secret-proxy-key-1234' },
        });
        assert.equal(okAuth.status, 200);
      },
      { apiKey: 'secret-proxy-key-1234' }
    );
  });

  it('GET /diary signs request in Authorization header and returns entries + totals', async () => {
    await withServer(
      () =>
        jsonResponse({
          food_entries: {
            food_entry: {
              food_entry_id: '10',
              food_id: '33691',
              serving_id: '3092',
              food_entry_name: 'Chicken Breast',
              food_entry_description: '200 g',
              meal: 'lunch',
              number_of_units: '200',
              calories: '330',
              protein: '62',
              carbohydrate: '0',
              fat: '7.1',
              date_int: '20785',
            },
          },
        }),
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/diary?date=2026-11-28`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          date: string;
          epochDay: number;
          entries: unknown[];
          totals: { kcal: number; protein: number; carbs: number; fat: number };
        };

        assert.equal(body.date, '2026-11-28');
        assert.equal(body.epochDay, 20785);
        assert.equal(body.entries.length, 1);
        assert.deepEqual(body.totals, { kcal: 330, protein: 62, carbs: 0, fat: 7.1, fiber: 0, sodium: 0 });

        assert.equal(calls.length, 1);
        const upstreamUrl = new URL(calls[0].url);
        assert.equal(upstreamUrl.searchParams.get('method'), 'food_entries.get.v2');
        assert.equal(upstreamUrl.searchParams.get('date'), '20785');
        assert.match(calls[0].headers.authorization, /^OAuth /);
        assert.ok(calls[0].headers.authorization.includes('oauth_signature='));
      }
    );
  });

  it('DELETE /diary/:entryId calls food_entry.delete and returns { deleted: true }', async () => {
    await withServer(
      () => jsonResponse({ success: { value: '1' } }),
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/diary/90001`, { method: 'DELETE' });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { deleted: true, food_entry_id: '90001' });

        assert.equal(calls.length, 1);
        const params = new URLSearchParams(calls[0].body);
        assert.equal(params.get('method'), 'food_entry.delete');
        assert.equal(params.get('food_entry_id'), '90001');
      }
    );
  });

  it('validates query parameters on GET /diary and GET /search', async () => {
    await withServer(
      () => jsonResponse({}),
      async (baseUrl, calls) => {
        const missingDate = await fetch(`${baseUrl}/diary`);
        assert.equal(missingDate.status, 400);

        const badDate = await fetch(`${baseUrl}/diary?date=2026-02-29`);
        assert.equal(badDate.status, 400);

        const preEpoch = await fetch(`${baseUrl}/diary?date=1969-12-31`);
        assert.equal(preEpoch.status, 400);

        const missingQ = await fetch(`${baseUrl}/search`);
        assert.equal(missingQ.status, 400);

        const badLimit = await fetch(`${baseUrl}/search?q=oats&limit=100`);
        assert.equal(badLimit.status, 400);

        assert.equal(calls.length, 0);
      }
    );
  });

  it('GET /search and GET /food/:id forward params and normalize responses', async () => {
    await withServer(
      (call) => {
        const u = new URL(call.url);
        if (u.searchParams.get('method') === 'foods.search') {
          return jsonResponse({
            foods: {
              food: {
                food_id: '33691',
                food_name: 'Chicken Breast',
                food_type: 'Generic',
                food_description: 'Per 100g - Calories: 165kcal',
              },
            },
          });
        }
        return jsonResponse({
          food: {
            food_id: '33691',
            food_name: 'Chicken Breast',
            food_type: 'Generic',
            servings: {
              serving: {
                serving_id: '3092',
                serving_description: '100 g',
                measurement_description: 'g',
                number_of_units: '100',
                metric_serving_amount: '100',
                metric_serving_unit: 'g',
                calories: '165',
                protein: '31',
                carbohydrate: '0',
                fat: '3.6',
              },
            },
          },
        });
      },
      async (baseUrl, calls) => {
        const searchRes = await fetch(`${baseUrl}/search?q=chicken+breast&limit=5`);
        assert.equal(searchRes.status, 200);
        const searchBody = (await searchRes.json()) as {
          limit: number;
          results: Array<{ food_id: string; name: string; brand: string | null }>;
        };
        assert.equal(searchBody.limit, 5);
        assert.equal(searchBody.results[0].food_id, '33691');
        assert.equal(searchBody.results[0].brand, null);

        const foodRes = await fetch(`${baseUrl}/food/33691`);
        assert.equal(foodRes.status, 200);
        const foodBody = (await foodRes.json()) as {
          food_id: string;
          servings: Array<{ serving_id: string; kcal: number; macros: { protein: number } }>;
        };
        assert.equal(foodBody.food_id, '33691');
        assert.equal(foodBody.servings[0].serving_id, '3092');
        assert.equal(foodBody.servings[0].kcal, 165);
        assert.equal(foodBody.servings[0].macros.protein, 31);

        assert.equal(calls.length, 2);
      }
    );
  });

  it('POST /log converts grams, rejects raw units on gram servings, guards underflow, and replays Idempotency-Key', async () => {
    const foodPayload = {
      food: {
        food_id: '4500',
        food_name: 'Rolled Oats',
        food_type: 'Generic',
        servings: {
          serving: [
            {
              serving_id: 's_gram',
              serving_description: '100 g',
              measurement_description: 'g',
              number_of_units: '100',
              metric_serving_amount: '100',
              metric_serving_unit: 'g',
              calories: '380',
              protein: '13',
              carbohydrate: '68',
              fat: '6.5',
            },
            {
              serving_id: 's_cup',
              serving_description: '1 cup',
              measurement_description: 'cup',
              number_of_units: '1',
              metric_serving_amount: '80',
              metric_serving_unit: 'g',
              calories: '304',
              protein: '10.4',
              carbohydrate: '54.4',
              fat: '5.2',
            },
          ],
        },
      },
    };

    let createCount = 0;
    await withServer(
      (call) => {
        if (call.method === 'GET') {
          return jsonResponse(foodPayload);
        }
        createCount += 1;
        return jsonResponse({ food_entry_id: { value: `9000${createCount}` } });
      },
      async (baseUrl, calls) => {
        // 1) Gram-based serving with Idempotency-Key: 200g -> number_of_units=200 (NOT 2!)
        const idemKey = '11111111-2222-4333-8444-555555555555';
        const gramRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idemKey,
          },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_gram',
            grams: 200,
            meal: 'Breakfast',
            date: '2026-11-28',
          }),
        });
        assert.equal(gramRes.status, 201);
        const gramBody = (await gramRes.json()) as {
          food_entry_id: string;
          number_of_units: number;
          epochDay: number;
        };
        assert.equal(gramBody.food_entry_id, '90001');
        assert.equal(gramBody.number_of_units, 200);
        assert.equal(gramBody.epochDay, 20785);

        const postCalls = () => calls.filter((c) => c.method === 'POST');
        assert.equal(postCalls().length, 1);
        const gramCreateParams = new URLSearchParams(postCalls()[0].body);
        assert.equal(gramCreateParams.get('method'), 'food_entry.create');
        assert.equal(gramCreateParams.get('number_of_units'), '200');
        assert.equal(gramCreateParams.get('food_entry_name'), 'Rolled Oats');
        assert.equal(gramCreateParams.get('meal'), 'breakfast');
        assert.equal(gramCreateParams.get('date'), '20785');

        // 1b) Replaying same Idempotency-Key + same payload returns cached 201 without calling FatSecret again
        const replayRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idemKey,
          },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_gram',
            grams: 200,
            meal: 'Breakfast',
            date: '2026-11-28',
          }),
        });
        assert.equal(replayRes.status, 201);
        assert.equal(replayRes.headers.get('idempotency-replayed'), 'true');
        assert.equal(postCalls().length, 1);

        // 1c) Same Idempotency-Key + different payload -> 409 IDEMPOTENCY_CONFLICT
        const conflictRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idemKey,
          },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_gram',
            grams: 250,
            meal: 'Breakfast',
            date: '2026-11-28',
          }),
        });
        assert.equal(conflictRes.status, 409);

        // 2) Cup-based serving: 120g of 80g/cup -> number_of_units=1.5
        const cupRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_cup',
            grams: 120,
            meal: 'Lunch',
            date: '2026-11-28',
          }),
        });
        assert.equal(cupRes.status, 201);
        const cupBody = (await cupRes.json()) as { number_of_units: number };
        assert.equal(cupBody.number_of_units, 1.5);
        assert.equal(postCalls().length, 2);
        const cupCreateParams = new URLSearchParams(postCalls()[1].body);
        assert.equal(cupCreateParams.get('number_of_units'), '1.5');
        assert.equal(cupCreateParams.get('meal'), 'lunch');

        // 3) Direct number_of_units works for count-based serving (s_cup)
        const unitsRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_cup',
            number_of_units: 2,
            meal: 'Other',
            date: '2026-11-28',
          }),
        });
        assert.equal(unitsRes.status, 201);
        assert.equal(postCalls().length, 3);
        const unitsCreateParams = new URLSearchParams(postCalls()[2].body);
        assert.equal(unitsCreateParams.get('number_of_units'), '2');

        // 3b) Raw number_of_units rejected on gram-based serving (F-03 guard)
        const rawOnGramRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_gram',
            number_of_units: 2,
            meal: 'Lunch',
            date: '2026-11-28',
          }),
        });
        assert.equal(rawOnGramRes.status, 400);
        const rawOnGramBody = (await rawOnGramRes.json()) as { error: { code: string } };
        assert.equal(rawOnGramBody.error.code, 'USE_GRAMS_FOR_GRAM_SERVING');

        // 3c) Underflow rejected with 400 UNIT_UNDERFLOW (0.1g on 80g cup = 0.00125 -> test 0.03g -> 400)
        const tinyUnitsRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_cup',
            number_of_units: 0.0001,
            meal: 'Lunch',
            date: '2026-11-28',
          }),
        });
        assert.equal(tinyUnitsRes.status, 400);
        const tinyBody = (await tinyUnitsRes.json()) as { error: { code: string } };
        assert.equal(tinyBody.error.code, 'UNIT_UNDERFLOW');

        // 4) Ambiguous payload specifying both grams and number_of_units is rejected
        const bothRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 's_gram',
            grams: 200,
            number_of_units: 2,
            meal: 'Dinner',
            date: '2026-11-28',
          }),
        });
        assert.equal(bothRes.status, 400);

        // 5) Unknown serving_id rejected with 400 before calling food_entry.create
        const badServingRes = await fetch(`${baseUrl}/log`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            food_id: '4500',
            serving_id: 'does_not_exist',
            grams: 100,
            meal: 'Dinner',
            date: '2026-11-28',
          }),
        });
        assert.equal(badServingRes.status, 400);
        assert.equal(postCalls().length, 3);
      }
    );
  });

  it('maps FatSecret auth, rate-limit, not-found, validation, and upstream errors distinctly and redacts secrets', async () => {
    // Auth / scope error (code 14) -> 401 UPSTREAM_AUTH_ERROR + secrets redacted
    await withServer(
      () =>
        jsonResponse({
          error: {
            code: 14,
            message:
              `Missing scope for ${TEST_CREDENTIALS.consumerSecret}, ` +
              `${percentEncode(TEST_CREDENTIALS.consumerSecret)}, ` +
              `and ${TEST_CREDENTIALS.tokenSecret}`,
          },
        }),
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/diary?date=2026-11-28`);
        assert.equal(res.status, 401);
        const text = await res.text();

        assert.ok(!text.includes(TEST_CREDENTIALS.consumerSecret));
        assert.ok(!text.includes(percentEncode(TEST_CREDENTIALS.consumerSecret)));
        assert.ok(!text.includes(TEST_CREDENTIALS.tokenSecret));
        assert.ok(text.includes('[REDACTED]'));

        const parsed = JSON.parse(text) as {
          error: { code: string; message: string; upstreamCode: number };
        };
        assert.equal(parsed.error.code, 'UPSTREAM_AUTH_ERROR');
        assert.equal(parsed.error.upstreamCode, 14);
        assert.match(parsed.error.message, /Missing scope/);
      }
    );

    // Rate limit (code 12) -> 429 RATE_LIMITED
    await withServer(
      () => jsonResponse({ error: { code: 12, message: 'Rate limit exceeded' } }),
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/search?q=oats`);
        assert.equal(res.status, 429);
        const body = (await res.json()) as { error: { code: string; upstreamCode: number } };
        assert.equal(body.error.code, 'RATE_LIMITED');
        assert.equal(body.error.upstreamCode, 12);
      }
    );

    // Missing entity (code 106) -> 404 UPSTREAM_NOT_FOUND
    await withServer(
      () => jsonResponse({ error: { code: 106, message: 'Invalid ID' } }),
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/food/999999`);
        assert.equal(res.status, 404);
        const body = (await res.json()) as { error: { code: string; upstreamCode: number } };
        assert.equal(body.error.code, 'UPSTREAM_NOT_FOUND');
        assert.equal(body.error.upstreamCode, 106);
      }
    );

    // Non-2xx upstream HTTP 401 OAuth error -> 401 UPSTREAM_AUTH_ERROR
    await withServer(
      () =>
        jsonResponse(
          {
            error: {
              code: 8,
              message: 'Invalid signature',
            },
          },
          401
        ),
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/search?q=oats`);
        assert.equal(res.status, 401);
        const body = (await res.json()) as {
          error: { code: string; message: string; upstreamCode: number };
        };
        assert.equal(body.error.code, 'UPSTREAM_AUTH_ERROR');
        assert.equal(body.error.upstreamCode, 8);
        assert.match(body.error.message, /Invalid signature/);
      }
    );
  });

  it('PATCH /diary/:entryId converts grams and calls food_entry.edit', async () => {
    await withServer(
      (call) => {
        const method = new URLSearchParams(call.body ?? '').get('method') ?? new URL(call.url).searchParams.get('method');
        if (method === 'food.get.v2' || method === 'food.get.v4') {
          return jsonResponse({
            food: {
              food_id: '1641',
              food_name: 'Chicken Breast',
              food_type: 'Generic',
              servings: {
                serving: {
                  serving_id: '50321',
                  serving_description: '100 g',
                  measurement_description: 'g',
                  metric_serving_amount: '100.000',
                  metric_serving_unit: 'g',
                  number_of_units: '100.000',
                  calories: '195',
                  protein: '29.55',
                  carbohydrate: '0',
                  fat: '7.72',
                },
              },
            },
          });
        }
        if (method === 'food_entry.edit') {
          return jsonResponse({ success: { value: '1' } });
        }
        throw new Error('Unexpected FatSecret method: ' + method);
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/diary/25511060515`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            food_id: '1641',
            serving_id: '50321',
            grams: 150,
            meal: 'Dinner',
            date: '2026-11-28',
            entry_name: 'Chicken Breast',
          }),
        });
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          food_entry_id: string;
          number_of_units: number;
          meal: string;
        };
        assert.equal(body.food_entry_id, '25511060515');
        assert.equal(body.number_of_units, 150);
        assert.equal(body.meal, 'Dinner');

        const editCall = calls.find(c => c.method === 'POST');
        assert.ok(editCall);
        const params = new URLSearchParams(editCall.body);
        assert.equal(params.get('method'), 'food_entry.edit');
        assert.equal(params.get('food_entry_id'), '25511060515');
        assert.equal(params.get('number_of_units'), '150');
        assert.equal(params.get('meal'), 'dinner');
      }
    );
  });
});
