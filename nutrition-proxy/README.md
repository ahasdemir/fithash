# FitHash FatSecret Nutrition Proxy

Standalone Node.js 20+ / TypeScript HTTP proxy that signs and forwards FatSecret Platform API requests using **OAuth 1.0a (HMAC-SHA1)**.

## Why This Proxy Exists

1. **No secrets in the mobile app:** FatSecret's consumer secret and OAuth user token secret must never be bundled into an Android APK / iOS IPA.
2. **Static allowlisted IPs:** FatSecret restricts API access and OAuth token minting to allowlisted server IPs, which mobile devices behind carrier NAT / dynamic Wi-Fi cannot satisfy.
3. **Consistent normalization & unit safety:** Normalizes FatSecret's XML-to-JSON quirks (single object vs. array, stringified numbers), enforces `Europe/Istanbul` local-day epoch dates, and converts grams to FatSecret's `number_of_units` using authoritative serving metadata.

## Requirements

- Node.js `>= 20.0.0` (uses built-in `fetch`, `node:http`, `node:crypto`, and `node:test`)
- Zero runtime dependencies (`typescript`, `@types/node`, and `tsx` are dev-only)

## Quick Start

```bash
cd nutrition-proxy
npm install
cp .env.example .env
# Edit .env with your FatSecret OAuth 1.0a credentials
npm run dev
```

Production build & run:

```bash
npm run build
npm start
```

Run tests:

```bash
npm test
```

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env`):

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `FATSECRET_CONSUMER_KEY` | Yes | — | FatSecret OAuth 1.0a consumer key |
| `FATSECRET_CONSUMER_SECRET` | Yes | — | FatSecret OAuth 1.0a consumer secret |
| `FATSECRET_TOKEN` | Yes | — | FatSecret 3-legged user OAuth access token |
| `FATSECRET_TOKEN_SECRET` | Yes | — | FatSecret 3-legged user OAuth token secret |
| `PORT` | No | `8787` | HTTP listen port |
| `HOST` | No | `0.0.0.0` | HTTP bind host |
| `FATSECRET_API_URL` | No | `https://platform.fatsecret.com/rest/server.api` | Upstream FatSecret REST endpoint |
| `FATSECRET_TIMEZONE` | No | `Europe/Istanbul` | Local calendar timezone for diary day math |
| `FATSECRET_TIMEOUT_MS` | No | `15000` | Upstream request timeout in milliseconds |

## Endpoints

All responses use `Content-Type: application/json; charset=utf-8`.

### 1. `GET /health`

Health check.

```bash
curl -s http://localhost:8787/health
```

Response (`200 OK`):

```json
{ "ok": true }
```

---

### 2. `GET /diary?date=YYYY-MM-DD`

Fetches the user's FatSecret diary entries for a local calendar day (`Europe/Istanbul`) and returns normalized entries plus daily macro totals.

```bash
curl -s "http://localhost:8787/diary?date=2026-11-28"
```

Response (`200 OK`):

```json
{
  "date": "2026-11-28",
  "epochDay": 20785,
  "entries": [
    {
      "food_entry_id": "987654321",
      "food_id": "33691",
      "serving_id": "3092",
      "name": "Chicken Breast",
      "meal": "Lunch",
      "food_entry_description": "200 g",
      "number_of_units": 200,
      "calories": 330,
      "protein": 62,
      "carbs": 0,
      "fat": 7.1,
      "date_int": 20785
    }
  ],
  "totals": {
    "kcal": 330,
    "protein": 62,
    "carbs": 0,
    "fat": 7.1
  }
}
```

---

### 3. `GET /search?q=<query>&limit=8`

Searches FatSecret's food database. `limit` (alias `maxResults`) defaults to `8` (range `1–50`).

```bash
curl -s "http://localhost:8787/search?q=chicken%20breast&limit=8"
```

Response (`200 OK`):

```json
{
  "query": "chicken breast",
  "limit": 8,
  "results": [
    {
      "food_id": "33691",
      "name": "Chicken Breast",
      "brand": null,
      "food_type": "Generic",
      "description": "Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g"
    }
  ]
}
```

---

### 4. `GET /food/:id`

Fetches serving definitions (metric amount/unit, kcal, macros) for a specific FatSecret `food_id`.

```bash
curl -s http://localhost:8787/food/33691
```

Response (`200 OK`):

```json
{
  "food_id": "33691",
  "name": "Chicken Breast",
  "brand": null,
  "food_type": "Generic",
  "servings": [
    {
      "serving_id": "3092",
      "description": "100 g",
      "measurement_description": "g",
      "number_of_units": 100,
      "metric_serving_amount": 100,
      "metric_serving_unit": "g",
      "kcal": 165,
      "macros": {
        "protein": 31.02,
        "carbs": 0,
        "fat": 3.57
      }
    }
  ]
}
```

---

### 5. `POST /log`

Logs a food entry via FatSecret's `food_entry.create`.

**Unit conversion safety:** The proxy always fetches the food's servings from FatSecret first and validates `serving_id`. When you pass `grams`, the proxy converts grams to FatSecret's `number_of_units` using the fetched serving metadata:
- **Gram-based servings** (e.g. `"100 g"`, `measurement_description: "g"`): `number_of_units` equals **grams** directly (`200 g` → `200`, never `2`).
- **Count-based servings** (`cup`, `piece`, `slice`, `oz`, etc.): `number_of_units` is converted to a serving **count** (`120 g` of a `240 g` cup → `0.5`).

You may pass **either** `grams` (recommended) **or** `number_of_units` (never both).

Example using `grams`:

```bash
curl -s -X POST http://localhost:8787/log \
  -H "Content-Type: application/json" \
  -d '{
    "food_id": "33691",
    "serving_id": "3092",
    "grams": 200,
    "meal": "Lunch",
    "date": "2026-11-28"
  }'
```

Example using `number_of_units`:

```bash
curl -s -X POST http://localhost:8787/log \
  -H "Content-Type: application/json" \
  -d '{
    "food_id": "4500",
    "serving_id": "901",
    "number_of_units": 1.5,
    "meal": "Breakfast",
    "date": "2026-11-28"
  }'
```

Response (`201 Created`):

```json
{
  "food_entry_id": "987654322",
  "food_id": "33691",
  "serving_id": "3092",
  "number_of_units": 200,
  "meal": "Lunch",
  "date": "2026-11-28",
  "epochDay": 20785
}
```

---

## Error Responses

All errors return a structured JSON envelope with secrets redacted:

```json
{
  "error": {
    "code": "UPSTREAM_ERROR",
    "message": "FatSecret error (14): Missing scope",
    "upstreamCode": 14
  }
}
```

- `400 Bad Request` — Invalid query/body parameter, invalid `YYYY-MM-DD` date, unknown `serving_id`, or unconvertible serving.
- `404 Not Found` — Unknown route.
- `405 Method Not Allowed` — Wrong HTTP method.
- `502 Bad Gateway` — FatSecret OAuth, scope, IP-allowlist, or upstream API error (secrets are always redacted).
- `504 Gateway Timeout` — Upstream FatSecret request timed out.
