import { createHmac, randomBytes } from 'node:crypto';

export type ParamPair = readonly [string, string];

export interface OAuth1SignInput {
  method: string;
  url: string;
  /** Additional query or x-www-form-urlencoded body parameters to include in signing. */
  params?: Record<string, string | number | undefined> | ReadonlyArray<ParamPair>;
  consumerKey: string;
  consumerSecret: string;
  token?: string;
  tokenSecret?: string;
  /** Optional deterministic nonce for testing; random 128-bit hex string by default. */
  nonce?: string;
  /** Optional deterministic Unix timestamp (seconds) for testing; current UTC epoch seconds by default. */
  timestamp?: string | number;
}

export interface OAuth1SignedResult {
  authorizationHeader: string;
  oauthParams: Record<string, string>;
  signature: string;
  baseString: string;
}

/**
 * Percent-encodes a string strictly per RFC 3986 Section 2.1 / RFC 5849 Section 3.6.
 * Unreserved characters: ALPHA / DIGIT / "-" / "." / "_" / "~".
 * JavaScript's `encodeURIComponent` leaves `!`, `'`, `(`, `)`, `*` unencoded, so we encode them.
 */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Constructs the Base String URI per RFC 5849 Section 3.4.1.2:
 * lowercase scheme & host, default port omitted (80 for http, 443 for https),
 * path retained, query and fragment excluded.
 */
export function normalizeBaseUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const scheme = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

  const isDefaultPort =
    (scheme === 'http:' && (parsed.port === '' || parsed.port === '80')) ||
    (scheme === 'https:' && (parsed.port === '' || parsed.port === '443'));

  const hostWithPort = isDefaultPort ? hostname : `${hostname}:${parsed.port}`;
  return `${scheme}//${hostWithPort}${parsed.pathname}`;
}

/**
 * Normalizes request + OAuth parameters per RFC 5849 Section 3.4.1.3.2:
 * 1. Percent-encode every key and value per RFC 3986.
 * 2. Sort lexicographically (byte order) by encoded key, then by encoded value.
 * 3. Join each pair with `=` and pairs with `&`.
 */
export function normalizeParameters(params: ReadonlyArray<ParamPair>): string {
  const encoded: Array<[string, string]> = params.map(([k, v]) => [
    percentEncode(k),
    percentEncode(v),
  ]);

  encoded.sort(([k1, v1], [k2, v2]) => {
    if (k1 < k2) return -1;
    if (k1 > k2) return 1;
    if (v1 < v2) return -1;
    if (v1 > v2) return 1;
    return 0;
  });

  return encoded.map(([k, v]) => `${k}=${v}`).join('&');
}

/**
 * Builds the OAuth 1.0a Signature Base String per RFC 5849 Section 3.4.1.1:
 * `METHOD&percentEncode(baseUrl)&percentEncode(normalizedParams)`
 */
export function buildSignatureBaseString(
  method: string,
  url: string,
  params: ReadonlyArray<ParamPair>
): string {
  const httpMethod = method.trim().toUpperCase();
  const baseUrl = normalizeBaseUrl(url);
  const normalizedParams = normalizeParameters(params);

  return `${httpMethod}&${percentEncode(baseUrl)}&${percentEncode(normalizedParams)}`;
}

/**
 * Computes the HMAC-SHA1 signature (base64) per RFC 5849 Section 3.4.2.
 * Signing key is `percentEncode(consumerSecret) + "&" + percentEncode(tokenSecret ?? "")`.
 */
export function computeHmacSha1Signature(
  baseString: string,
  consumerSecret: string,
  tokenSecret = ''
): string {
  const signingKey = `${percentEncode(consumerSecret)}&${percentEncode(tokenSecret)}`;
  return createHmac('sha1', signingKey).update(baseString, 'utf8').digest('base64');
}

/**
 * Formats the RFC 5849 Section 3.5.1 `Authorization: OAuth ...` header.
 */
export function buildAuthorizationHeader(oauthParams: Record<string, string>): string {
  const entries = Object.entries(oauthParams).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const serialized = entries
    .map(([key, value]) => `${percentEncode(key)}="${percentEncode(value)}"`)
    .join(', ');
  return `OAuth ${serialized}`;
}

function toParamPairs(
  params?: Record<string, string | number | undefined> | ReadonlyArray<ParamPair>
): ParamPair[] {
  if (!params) return [];
  if (Array.isArray(params)) {
    return params.map(([k, v]) => [String(k), String(v)] as const);
  }
  const pairs: ParamPair[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      pairs.push([key, String(value)]);
    }
  }
  return pairs;
}

/**
 * Signs an HTTP request using OAuth 1.0a HMAC-SHA1 and returns the
 * `Authorization` header along with the signature and base string.
 */
export function signOAuth1Request(input: OAuth1SignInput): OAuth1SignedResult {
  const parsedUrl = new URL(input.url);
  const nonce = input.nonce ?? randomBytes(16).toString('hex');
  const timestamp =
    input.timestamp !== undefined
      ? String(input.timestamp)
      : String(Math.floor(Date.now() / 1000));

  const oauthParams: Record<string, string> = {
    oauth_consumer_key: input.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: timestamp,
    oauth_version: '1.0',
  };

  if (input.token !== undefined && input.token !== '') {
    oauthParams.oauth_token = input.token;
  }

  // Collect URL query parameters + extra params + oauth_* params (excluding oauth_signature).
  const allParams: ParamPair[] = [];
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    allParams.push([k, v]);
  }
  for (const pair of toParamPairs(input.params)) {
    if (pair[0] !== 'oauth_signature') {
      allParams.push(pair);
    }
  }
  for (const [k, v] of Object.entries(oauthParams)) {
    allParams.push([k, v]);
  }

  const baseString = buildSignatureBaseString(input.method, input.url, allParams);
  const signature = computeHmacSha1Signature(
    baseString,
    input.consumerSecret,
    input.tokenSecret ?? ''
  );

  const signedOAuthParams: Record<string, string> = {
    ...oauthParams,
    oauth_signature: signature,
  };

  return {
    authorizationHeader: buildAuthorizationHeader(signedOAuthParams),
    oauthParams: signedOAuthParams,
    signature,
    baseString,
  };
}
