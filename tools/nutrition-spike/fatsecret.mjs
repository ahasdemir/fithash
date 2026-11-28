import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FATSECRET_API_URL = 'https://platform.fatsecret.com/rest/server.api';
export const DEFAULT_CONFIG_PATH = path.join(os.homedir(), '.config', 'fatsecret', 'config.json');

const ALLOWED_METHODS = new Set(['foods.search', 'food.get.v4']);

/**
 * RFC 3986 percent encoding required by OAuth 1.0a.
 */
export function rfc3986Encode(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  );
}

/**
 * Load FatSecret OAuth 1.0a credentials from disk.
 */
export function loadConfig(configPath = DEFAULT_CONFIG_PATH) {
  const resolved = configPath.startsWith('~')
    ? path.join(os.homedir(), configPath.slice(1))
    : path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`FatSecret config not found at ${resolved}`);
  }
  const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  const consumerKey = raw.consumer_key || raw.consumerKey;
  const consumerSecret = raw.consumer_secret || raw.consumerSecret;
  const oauthToken = raw.oauth_token || raw.oauthToken || '';
  const oauthTokenSecret = raw.oauth_token_secret || raw.oauthTokenSecret || '';

  if (!consumerKey || !consumerSecret) {
    throw new Error(`FatSecret config at ${resolved} is missing consumer_key or consumer_secret`);
  }
  return { consumerKey, consumerSecret, oauthToken, oauthTokenSecret };
}

/**
 * Build OAuth 1.0a HMAC-SHA1 signed query parameters.
 */
export function signOAuth1Params({
  method = 'GET',
  url = FATSECRET_API_URL,
  params,
  config,
  timestamp = Math.floor(Date.now() / 1000).toString(),
  nonce = crypto.randomBytes(16).toString('hex'),
}) {
  const oauthParams = {
    ...params,
    oauth_consumer_key: config.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(timestamp),
    oauth_version: '1.0',
  };

  if (config.oauthToken) {
    oauthParams.oauth_token = config.oauthToken;
  }

  const normalizedPairs = Object.entries(oauthParams)
    .map(([k, v]) => [rfc3986Encode(k), rfc3986Encode(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));

  const paramString = normalizedPairs.map(([k, v]) => `${k}=${v}`).join('&');
  const signatureBaseString = [
    method.toUpperCase(),
    rfc3986Encode(url),
    rfc3986Encode(paramString),
  ].join('&');

  const signingKey = `${rfc3986Encode(config.consumerSecret)}&${rfc3986Encode(config.oauthTokenSecret || '')}`;
  const signature = crypto
    .createHmac('sha1', signingKey)
    .update(signatureBaseString)
    .digest('base64');

  return {
    ...oauthParams,
    oauth_signature: signature,
  };
}

/**
 * Perform a strictly READ-ONLY FatSecret REST API call.
 */
export async function callFatSecret(methodName, methodParams, config, { timeoutMs = 15000 } = {}) {
  if (!ALLOWED_METHODS.has(methodName)) {
    throw new Error(`Refusing non-read-only or disallowed FatSecret method: ${methodName}`);
  }

  const signed = signOAuth1Params({
    method: 'GET',
    url: FATSECRET_API_URL,
    params: {
      method: methodName,
      format: 'json',
      ...methodParams,
    },
    config,
  });

  const query = Object.entries(signed)
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join('&');

  const url = `${FATSECRET_API_URL}?${query}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`FatSecret returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    if (!res.ok) {
      throw new Error(`FatSecret HTTP ${res.status}: ${JSON.stringify(json)}`);
    }
    if (json.error) {
      throw new Error(`FatSecret API error ${json.error.code}: ${json.error.message}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Normalize FatSecret's XML-to-JSON quirk where 1 item is an object and N items is an array.
 */
export function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Search FatSecret foods (max 5 results).
 */
export async function searchFoods(searchExpression, config, { maxResults = 5 } = {}) {
  const data = await callFatSecret(
    'foods.search',
    {
      search_expression: searchExpression,
      max_results: String(Math.min(Math.max(1, maxResults), 5)),
    },
    config,
  );
  const foods = asArray(data?.foods?.food);
  return foods.map((f) => ({
    foodId: String(f.food_id),
    name: f.food_name || '',
    brandName: f.brand_name || null,
    foodType: f.food_type || '',
    description: f.food_description || '',
    url: f.food_url || '',
  }));
}

/**
 * Fetch detailed food entry including all servings via food.get.v4.
 */
export async function getFoodV4(foodId, config) {
  const data = await callFatSecret('food.get.v4', { food_id: String(foodId) }, config);
  const food = data?.food;
  if (!food) return null;

  const servings = asArray(food?.servings?.serving).map((s) => ({
    servingId: String(s.serving_id ?? ''),
    description: s.serving_description || '',
    measurementDescription: s.measurement_description || '',
    numberOfUnits: s.number_of_units != null ? Number(s.number_of_units) : null,
    metricAmount: s.metric_serving_amount != null ? Number(s.metric_serving_amount) : null,
    metricUnit: s.metric_serving_unit || null,
    calories: s.calories != null ? Number(s.calories) : null,
    protein: s.protein != null ? Number(s.protein) : null,
    carbs: s.carbohydrate != null ? Number(s.carbohydrate) : null,
    fat: s.fat != null ? Number(s.fat) : null,
    isDefault: s.is_default === '1' || s.is_default === 1,
  }));

  return {
    foodId: String(food.food_id),
    name: food.food_name || '',
    brandName: food.brand_name || null,
    foodType: food.food_type || '',
    servings,
  };
}
