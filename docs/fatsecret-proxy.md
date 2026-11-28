# FatSecret Proxy Contract

This document defines the HTTP contract between the FitHash mobile app (`src/services/fatsecret/client.ts`) and the FitHash FatSecret proxy service.

> **Current Phase:** Read-only (`GET /diary`, `GET /search`). `POST /log` is specified below so the proxy can be built once and reused when logging is enabled.

---

## Why This Proxy Exists

FitHash **must not** talk directly to the FatSecret Platform API from the mobile app for two hard architectural and security reasons:

1. **IP-Allowlisted OAuth Token Minting:** FatSecret restricts OAuth token issuance and API access to pre-registered static server IPs. Mobile phones operate behind dynamic carrier NAT and changing Wi-Fi networks, so an Android/iOS client can never satisfy FatSecret's IP allowlist.
2. **No Consumer Secrets in an APK/IPA:** Minting OAuth 2.0 tokens or signing OAuth 1.0a requests requires FatSecret's `consumer_secret` / `client_secret` (and, for 3-legged diary access, user OAuth tokens). Anything compiled into a React Native bundle or APK can be trivially extracted via `apktool` / Hermes disassembly. All FatSecret credentials must remain strictly server-side inside the proxy.

Secondary benefits of the proxy:
- Isolates FatSecret's quirky XML-converted JSON shapes (e.g., single object vs. array for `food_entry` / `food` / `serving`, stringified decimals).
- Keeps local-day (`Europe/Istanbul`) epoch-day translation consistent across client and server.

---

## General Conventions

- **Base URL:** Configured in the app via `EXPO_PUBLIC_FATSECRET_PROXY_URL` (`src/constants/fatsecret.ts`). No secrets or FatSecret headers are sent by the mobile app.
- **Content Type:** `application/json; charset=utf-8` for all request and response bodies.
- **Timezone & Dates:** All `date` parameters are **local calendar dates (`YYYY-MM-DD`) in `Europe/Istanbul`**, never UTC. FatSecret's `date` (`date_int`) parameter is integer days since `1970-01-01` in that local calendar day (e.g. `2026-04-16T22:30:00Z` is `2026-04-17` in Istanbul).
- **Error Envelope:** Non-2xx responses return a structured JSON error:

```json
{
  "error": {
    "code": "UPSTREAM_ERROR",
    "message": "Human-readable explanation",
    "upstreamStatus": 502
  }
}
```

---

## Endpoints

### 1. `GET /diary?date=YYYY-MM-DD`

Fetches the user's FatSecret food diary entries for a single local calendar day.

#### Query Parameters

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `date` | `string` (`YYYY-MM-DD`) | Yes | Local calendar date in `Europe/Istanbul` (e.g. `2026-11-28`). |

#### Upstream Mapping

- Convert `date` (`YYYY-MM-DD`) directly to FatSecret's integer epoch day (`days since 1970-01-01`, using pure Gregorian calendar arithmetic on `(year, month, day)` — never `Date.now()` UTC math).
- Call FatSecret `food_entries.get.v2` with `date=<epochDay>` and `format=json`.
- Normalize single-item `food_entry` object vs. array vs. missing `food_entries` into an `entries` array.

#### Response `200 OK`

```json
{
  "date": "2026-11-28",
  "epochDay": 20785,
  "entries": [
    {
      "entryId": "987654321",
      "foodId": "33691",
      "servingId": "3092",
      "name": "Chicken Breast (Skinless, Cooked)",
      "brandName": null,
      "meal": "Lunch",
      "servingDescription": "200 g",
      "numberOfUnits": 200,
      "calories": 330,
      "protein": 62.0,
      "carbs": 0,
      "fat": 7.1,
      "dateInt": 20785
    }
  ]
}
```

Empty day response (`200 OK`):

```json
{
  "date": "2026-11-28",
  "epochDay": 20785,
  "entries": []
}
```

> **Note:** `src/services/fatsecret/client.ts` also tolerates raw FatSecret `food_entries.get` payloads (`{ food_entries: { food_entry: ... } }`), stringified numbers, and missing `meal` values, grouping entries into `Breakfast | Lunch | Dinner | Other` and computing daily macro totals client-side.

#### Error Responses

- `400 Bad Request` — Missing or invalid `date` format (not a real `YYYY-MM-DD` calendar date).
- `401 Unauthorized` — Proxy's FatSecret user token is missing/revoked.
- `502 Bad Gateway` / `504 Gateway Timeout` — Upstream FatSecret failure or timeout.

---

### 2. `GET /search?q=<query>&maxResults=<n>`

Searches FatSecret's food catalog and returns candidate foods (read-only).

> **Turkish Alias Note:** Turkish food names search poorly in FatSecret. FitHash resolves Turkish queries (e.g. `tavuk göğsü` → `chicken breast`, `yulaf` → `oats`) using its client-side alias map before calling `GET /search?q=...`. The proxy forwards `q` verbatim to FatSecret.

#### Query Parameters

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `q` | `string` | Yes | Non-empty search expression (URL-encoded). |
| `maxResults` | `integer` (`1–50`) | No | Maximum candidate results to return (proxy default: `20`). |

#### Upstream Mapping

- Call FatSecret `foods.search` (or `foods.search.v3`) with `search_expression=<q>`, `max_results=<maxResults>`, `format=json`.
- Normalize single-item `food` object vs. array vs. empty results into a `results` array.

#### Response `200 OK`

```json
{
  "query": "chicken breast",
  "results": [
    {
      "foodId": "33691",
      "name": "Chicken Breast",
      "brandName": null,
      "foodType": "Generic",
      "description": "Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g",
      "servingDescription": "100g",
      "calories": 165,
      "protein": 31.02,
      "carbs": 0,
      "fat": 3.57,
      "servings": [
        {
          "servingId": "3092",
          "description": "100 g",
          "measurementDescription": "g",
          "metricAmount": 100,
          "metricUnit": "g",
          "numberOfUnits": 100,
          "calories": 165,
          "protein": 31.02,
          "carbs": 0,
          "fat": 3.57
        }
      ],
      "url": "https://www.fatsecret.com/calories-nutrition/generic/chicken-breast"
    }
  ]
}
```

Empty search response (`200 OK`):

```json
{
  "query": "xyznonexistentfood",
  "results": []
}
```

#### Error Responses

- `400 Bad Request` — Missing/blank `q` parameter or out-of-range `maxResults`.
- `429 Too Many Requests` — Rate limit hit on proxy or upstream FatSecret quota.
- `502 Bad Gateway` / `504 Gateway Timeout` — Upstream FatSecret failure or timeout.

---

### 3. `POST /log` *(Planned — Not Yet Called by Read-Only App)*

Logs a food entry into the user's FatSecret diary for a local calendar day.

#### Request Body

```json
{
  "date": "2026-11-28",
  "meal": "Lunch",
  "foodId": "33691",
  "servingId": "3092",
  "numberOfUnits": 200,
  "entryName": "Chicken Breast"
}
```

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `date` | `string` (`YYYY-MM-DD`) | Yes | Local calendar date in `Europe/Istanbul`. |
| `meal` | `'Breakfast' \| 'Lunch' \| 'Dinner' \| 'Other'` | Yes | Target meal bucket. |
| `foodId` | `string` | Yes | FatSecret `food_id`. |
| `servingId` | `string` | Yes | FatSecret `serving_id`. |
| `numberOfUnits` | `number` (`> 0`) | Yes | Pre-converted `number_of_units` (see unit rule below). |
| `entryName` | `string` | No | Optional display override for `food_entry_name`. |

#### Critical `numberOfUnits` Semantics

Per live verification against FatSecret (`src/services/fatsecret/units.ts` → `gramToUnits`):
- For **gram-based servings** (e.g. `"100 g"`, `measurement_description: "g"`), `numberOfUnits` is in **grams**, NOT a multiple of 100 g. Passing `2` logs `"2 g"`; passing `200` logs `"200 g"`.
- For **count-based servings** (`cup`, `piece`, `slice`, `oz`, `large`, etc.), `numberOfUnits` is a **count** of that serving unit (e.g. `0.5` cup, `2` pieces).

The proxy must forward `numberOfUnits` to FatSecret's `food_entry.create` as `number_of_units` without re-scaling it.

#### Upstream Mapping

- Convert `date` (`YYYY-MM-DD`) to local `epochDay` (`date_int`).
- Call FatSecret `food_entry.create` with:
  - `food_id = foodId`
  - `food_entry_name = entryName` (or resolved food name)
  - `serving_id = servingId`
  - `number_of_units = numberOfUnits`
  - `meal = meal.toLowerCase()` (`breakfast` | `lunch` | `dinner` | `other`)
  - `date = epochDay`

#### Response `201 Created`

```json
{
  "entryId": "987654322",
  "date": "2026-11-28",
  "epochDay": 20785
}
```

#### Error Responses

- `400 Bad Request` — Invalid `date`, unsupported `meal`, missing IDs, or `numberOfUnits <= 0`.
- `401 Unauthorized` — Proxy's FatSecret user OAuth token is missing/expired.
- `502 Bad Gateway` / `504 Gateway Timeout` — Upstream FatSecret failure or timeout.
