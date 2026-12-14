/**
 * Pure TypeScript OAuth 1.0a (RFC 5849) HMAC-SHA1 signer and FatSecret HTTP helpers.
 *
 * - Zero Node.js or external crypto dependencies (works identically in Hermes/RN, Node, and web).
 * - Strict RFC 3986 percent-encoding (space -> %20, never +; encodes !, ', (, ), *).
 * - Implements FIPS 180-4 SHA-1 and RFC 2104 HMAC-SHA1 directly over Uint8Array.
 * - Never logs secrets and redacts credentials from all surfaced error messages.
 */

import { pick } from '../../i18n/core';

export const FATSECRET_REQUEST_TOKEN_URL =
  'https://authentication.fatsecret.com/oauth/request_token';
export const FATSECRET_AUTHORIZE_URL =
  'https://authentication.fatsecret.com/oauth/authorize';
export const FATSECRET_ACCESS_TOKEN_URL =
  'https://authentication.fatsecret.com/oauth/access_token';
export const FATSECRET_API_URL =
  'https://platform.fatsecret.com/rest/server.api';

export const FATSECRET_AUTH_INVALID_MESSAGE =
  'FatSecret oturumu geçersiz, yeniden bağlan';

export function getFatSecretAuthInvalidMessage(): string {
  return pick(
    FATSECRET_AUTH_INVALID_MESSAGE,
    'FatSecret session expired, please reconnect'
  );
}

const DEFAULT_OAUTH_TIMEOUT_MS = 10_000;

/**
 * FatSecret Platform API error codes indicating invalid/expired OAuth credentials or signature.
 * 2: Missing OAuth parameter, 5: Invalid consumer key, 6: Invalid/expired timestamp,
 * 7: Invalid/used nonce, 8: Invalid signature, 9: Invalid/expired token,
 * 10: Invalid/expired request token, 11: Invalid verifier, 13: Invalid session/unauthorized,
 * 14: Insufficient permissions/scope, 21: Invalid IP.
 */
export const FATSECRET_AUTH_ERROR_CODES = new Set<number>([
  2, 5, 6, 7, 8, 9, 10, 11, 13, 14, 21,
]);

export const FATSECRET_VALIDATION_ERROR_CODES = new Set<number>([
  101, 102, 107, 108,
]);

export type ParamPair = readonly [string, string];

export interface OAuth1Credentials {
  consumerKey: string;
  consumerSecret: string;
  oauthToken?: string;
  oauthTokenSecret?: string;
}

export interface OAuth1SignInput {
  method: string;
  url: string;
  /** Additional query or x-www-form-urlencoded body parameters to include in signing. */
  params?: Record<string, string | number | undefined> | ReadonlyArray<ParamPair>;
  consumerKey: string;
  consumerSecret: string;
  token?: string;
  tokenSecret?: string;
  /** OAuth 1.0a callback (e.g. "oob" or callback URL). */
  callback?: string;
  /** OAuth 1.0a verifier PIN returned to the user after authorization. */
  verifier?: string;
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

export interface OAuth1HttpOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  nonce?: string;
  timestamp?: string | number;
}

export interface OAuth1RequestTokenResult {
  oauthToken: string;
  oauthTokenSecret: string;
  callbackConfirmed: boolean;
}

export interface OAuth1AccessTokenResult {
  oauthToken: string;
  oauthTokenSecret: string;
}

export interface SignedPostOptions extends OAuth1HttpOptions {
  apiUrl?: string;
}

export interface SignedPostResponse<T = unknown> {
  status: number;
  data: T;
}

export type FatSecretOAuthErrorKind =
  | 'AUTH_ERROR'
  | 'RATE_LIMITED'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'API_ERROR'
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE';

export class FatSecretOAuthError extends Error {
  public readonly kind: FatSecretOAuthErrorKind;
  public readonly status?: number;
  public readonly upstreamCode?: number;

  constructor(
    kind: FatSecretOAuthErrorKind,
    message: string,
    status?: number,
    upstreamCode?: number
  ) {
    super(message);
    this.name = 'FatSecretOAuthError';
    this.kind = kind;
    this.status = status;
    this.upstreamCode = upstreamCode;
  }
}

// --- Pure TypeScript UTF-8, Base64, SHA-1, and HMAC-SHA1 ---

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Encodes a JavaScript UTF-16 string into UTF-8 bytes without relying on
 * `TextEncoder` or Node's `Buffer`.
 */
export function utf8ToBytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let codePoint = input.charCodeAt(i);
    // Handle UTF-16 surrogate pairs
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = ((codePoint - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

/**
 * Encodes raw bytes to standard Base64 (RFC 4648).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;

    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
    out += hasB1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : '=';
    out += hasB2 ? BASE64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

function rotl32(value: number, shift: number): number {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

/**
 * Computes the SHA-1 digest (FIPS 180-4) of `data` as a 20-byte `Uint8Array`.
 */
export function sha1(data: Uint8Array): Uint8Array {
  const len = data.length;
  // Pad with 0x80, then zeros until length ≡ 56 (mod 64), then 8-byte big-endian bit length
  const rem = (len + 9) % 64;
  const paddedLen = len + 9 + (rem === 0 ? 0 : 64 - rem);
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[len] = 0x80;

  const bitLenHi = Math.floor(len / 0x20000000); // len * 8 >>> 32
  const bitLenLo = (len << 3) >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }

      const temp = (rotl32(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  return out;
}

/**
 * Computes HMAC-SHA1 (RFC 2104) of `message` under `key` as a 20-byte `Uint8Array`.
 */
export function hmacSha1(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockSize = 64;
  const keyBlock = new Uint8Array(blockSize);
  if (key.length > blockSize) {
    keyBlock.set(sha1(key));
  } else {
    keyBlock.set(key);
  }

  const innerInput = new Uint8Array(blockSize + message.length);
  const outerInput = new Uint8Array(blockSize + 20);
  for (let i = 0; i < blockSize; i++) {
    innerInput[i] = keyBlock[i] ^ 0x36;
    outerInput[i] = keyBlock[i] ^ 0x5c;
  }
  innerInput.set(message, blockSize);

  const innerHash = sha1(innerInput);
  outerInput.set(innerHash, blockSize);
  return sha1(outerInput);
}

// --- RFC 5849 / RFC 3986 OAuth 1.0a Signing Primitives ---

/**
 * Percent-encodes a string strictly per RFC 3986 Section 2.1 / RFC 5849 Section 3.6.
 * Unreserved characters: ALPHA / DIGIT / "-" / "." / "_" / "~".
 * Space is encoded as `%20` (never `+`), and `!`, `'`, `(`, `)`, `*` are percent-encoded.
 */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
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
  const digest = hmacSha1(utf8ToBytes(signingKey), utf8ToBytes(baseString));
  return bytesToBase64(digest);
}

/**
 * Formats the RFC 5849 Section 3.5.1 `Authorization: OAuth ...` header.
 */
export function buildAuthorizationHeader(oauthParams: Record<string, string>): string {
  const entries = Object.entries(oauthParams).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  const serialized = entries
    .map(([key, value]) => `${percentEncode(key)}="${percentEncode(value)}"`)
    .join(', ');
  return `OAuth ${serialized}`;
}

/**
 * Generates a 128-bit random hex nonce using WebCrypto when available,
 * falling back to Math.random mixed with timestamp when absent.
 */
export function generateOAuthNonce(): string {
  const bytes = new Uint8Array(16);
  const gCrypto =
    typeof globalThis !== 'undefined' && 'crypto' in globalThis
      ? (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }).crypto
      : undefined;

  if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
    gCrypto.getRandomValues(bytes);
  } else {
    const seed = Date.now();
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (Math.floor(Math.random() * 256) ^ ((seed >>> (i % 4) * 8) & 0xff)) & 0xff;
    }
  }

  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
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
 * `Authorization` header along with the signature, oauth params, and base string.
 */
export function signOAuth1Request(input: OAuth1SignInput): OAuth1SignedResult {
  const parsedUrl = new URL(input.url);
  const nonce = input.nonce ?? generateOAuthNonce();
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

  if (input.callback !== undefined && input.callback !== '') {
    oauthParams.oauth_callback = input.callback;
  }

  if (input.token !== undefined && input.token !== '') {
    oauthParams.oauth_token = input.token;
  }

  if (input.verifier !== undefined && input.verifier !== '') {
    oauthParams.oauth_verifier = input.verifier;
  }

  // Collect URL query parameters + extra params + oauth_* params (excluding oauth_signature).
  const allParams: ParamPair[] = [];
  parsedUrl.searchParams.forEach((v, k) => {
    if (k !== 'oauth_signature') {
      allParams.push([k, v]);
    }
  });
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

// --- Secret Redaction & Form Helpers ---

export function redactOAuthSecrets(
  text: string,
  credentials: Partial<OAuth1Credentials>
): string {
  const candidates = [
    credentials.consumerSecret ?? '',
    credentials.oauthTokenSecret ?? '',
    credentials.consumerKey ?? '',
    credentials.oauthToken ?? '',
  ]
    .filter(value => value.length > 0)
    .flatMap(value => [value, percentEncode(value)]);

  const unique = [...new Set(candidates)].sort((a, b) => b.length - a.length);
  let sanitized = text;
  for (const secret of unique) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  return sanitized;
}

export function encodeFormParams(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${percentEncode(k)}=${percentEncode(v)}`)
    .join('&');
}

function parseFormEncodedBody(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  const trimmed = text.trim();
  if (!trimmed) return result;
  for (const pair of trimmed.split('&')) {
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
    const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
      result[key] = val;
    } catch {
      result[rawKey] = rawVal;
    }
  }
  return result;
}

function isAuthErrorMessage(message: string): boolean {
  return /invalid signature|invalid.*token|invalid.*consumer|oauth_problem|unauthorized|signature_invalid|token_rejected/i.test(
    message
  );
}

interface FatSecretErrorEnvelope {
  error?: {
    code?: number | string;
    message?: string;
  };
}

export function parseFatSecretErrorEnvelope(
  payload: unknown,
  credentials: Partial<OAuth1Credentials>,
  httpStatus?: number
): FatSecretOAuthError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) {
    return null;
  }

  const errObj = (payload as FatSecretErrorEnvelope).error;
  if (!errObj || typeof errObj !== 'object') {
    return null;
  }

  const rawCode = errObj.code !== undefined ? Number(errObj.code) : undefined;
  const upstreamCode =
    rawCode !== undefined && Number.isFinite(rawCode) ? rawCode : undefined;
  const rawMessage =
    typeof errObj.message === 'string' && errObj.message.trim()
      ? errObj.message.trim()
      : pick('Bilinmeyen FatSecret API hatası', 'Unknown FatSecret API error');

  const isAuth =
    (upstreamCode !== undefined && FATSECRET_AUTH_ERROR_CODES.has(upstreamCode)) ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    isAuthErrorMessage(rawMessage);

  if (isAuth) {
    return new FatSecretOAuthError(
      'AUTH_ERROR',
      getFatSecretAuthInvalidMessage(),
      401,
      upstreamCode
    );
  }

  const safeMessage = redactOAuthSecrets(rawMessage, credentials);

  if (upstreamCode === 12 || httpStatus === 429) {
    return new FatSecretOAuthError('RATE_LIMITED', safeMessage, 429, upstreamCode);
  }

  if (upstreamCode === 106 || httpStatus === 404) {
    return new FatSecretOAuthError('NOT_FOUND', safeMessage, 404, upstreamCode);
  }

  if (
    (upstreamCode !== undefined && FATSECRET_VALIDATION_ERROR_CODES.has(upstreamCode)) ||
    httpStatus === 400
  ) {
    return new FatSecretOAuthError('VALIDATION_ERROR', safeMessage, 400, upstreamCode);
  }

  const formatted =
    upstreamCode !== undefined
      ? pick(`FatSecret hatası (${upstreamCode}): ${safeMessage}`, `FatSecret error (${upstreamCode}): ${safeMessage}`)
      : pick(`FatSecret hatası: ${safeMessage}`, `FatSecret error: ${safeMessage}`);

  return new FatSecretOAuthError(
    'API_ERROR',
    formatted,
    httpStatus && httpStatus >= 400 ? httpStatus : 502,
    upstreamCode
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  options: OAuth1HttpOptions,
  credentials: Partial<OAuth1Credentials>
): Promise<{ status: number; ok: boolean; text: string }> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new FatSecretOAuthError('NETWORK_ERROR', pick('Ağ istemcisi kullanılamıyor.', 'Network client is unavailable.'));
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS;
  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  let timedOut = false;

  const onExternalAbort = () => controller?.abort();
  if (options.signal && controller) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  try {
    const response = await fetchFn(url, {
      ...init,
      signal: controller?.signal,
    });
    const text = await response.text();
    return { status: response.status, ok: response.ok, text };
  } catch (err: unknown) {
    const isAbort =
      timedOut ||
      (err instanceof Error &&
        (err.name === 'AbortError' || /abort/i.test(err.message)));
    if (isAbort) {
      throw new FatSecretOAuthError(
        'TIMEOUT',
        pick('FatSecret isteği zaman aşımına uğradı.', 'FatSecret request timed out.')
      );
    }
    const rawMsg =
      err instanceof Error ? err.message : pick('FatSecret sunucusuna ulaşılamadı.', 'Could not reach FatSecret server.');
    throw new FatSecretOAuthError(
      'NETWORK_ERROR',
      redactOAuthSecrets(rawMsg, credentials)
    );
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

// --- FatSecret 3-Legged OAuth 1.0a Flow & Signed REST Calls ---

/**
 * Step 1 of 3-legged OAuth 1.0a (PIN / out-of-band flow):
 * `POST https://authentication.fatsecret.com/oauth/request_token` with `oauth_callback=oob`.
 */
export async function requestToken(
  consumerKey: string,
  consumerSecret: string,
  options: OAuth1HttpOptions = {}
): Promise<OAuth1RequestTokenResult> {
  const trimmedKey = consumerKey.trim();
  const trimmedSecret = consumerSecret.trim();
  if (!trimmedKey || !trimmedSecret) {
    throw new FatSecretOAuthError(
      'VALIDATION_ERROR',
      pick('Consumer Key ve Consumer Secret gereklidir.', 'Consumer Key and Consumer Secret are required.'),
      400
    );
  }

  const creds: Partial<OAuth1Credentials> = {
    consumerKey: trimmedKey,
    consumerSecret: trimmedSecret,
  };

  const signed = signOAuth1Request({
    method: 'POST',
    url: FATSECRET_REQUEST_TOKEN_URL,
    consumerKey: trimmedKey,
    consumerSecret: trimmedSecret,
    callback: 'oob',
    nonce: options.nonce,
    timestamp: options.timestamp,
  });

  const body = encodeFormParams(signed.oauthParams);
  const res = await fetchWithTimeout(
    FATSECRET_REQUEST_TOKEN_URL,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/x-www-form-urlencoded, text/plain, */*',
      },
      body,
    },
    options,
    creds
  );

  if (!res.ok) {
    if (res.status === 401 || res.status === 403 || isAuthErrorMessage(res.text)) {
      throw new FatSecretOAuthError(
        'AUTH_ERROR',
        getFatSecretAuthInvalidMessage(),
        401
      );
    }
    throw new FatSecretOAuthError(
      'HTTP_ERROR',
      pick(
        `FatSecret istek jetonu alınamadı (HTTP ${res.status}): ${redactOAuthSecrets(res.text.slice(0, 160), creds)}`,
        `Could not obtain FatSecret request token (HTTP ${res.status}): ${redactOAuthSecrets(res.text.slice(0, 160), creds)}`
      ),
      res.status
    );
  }

  const parsed = parseFormEncodedBody(res.text);
  const oauthToken = (parsed.oauth_token ?? '').trim();
  const oauthTokenSecret = (parsed.oauth_token_secret ?? '').trim();
  const callbackConfirmed = parsed.oauth_callback_confirmed === 'true';

  if (!oauthToken || !oauthTokenSecret) {
    throw new FatSecretOAuthError(
      'INVALID_RESPONSE',
      pick('FatSecret geçerli bir istek jetonu döndürmedi.', 'FatSecret did not return a valid request token.'),
      res.status
    );
  }

  return {
    oauthToken,
    oauthTokenSecret,
    callbackConfirmed,
  };
}

/**
 * Step 2 of 3-legged OAuth 1.0a:
 * Returns the browser authorization URL where the user approves access and receives a PIN.
 */
export function authorizeUrl(token: string): string {
  return `${FATSECRET_AUTHORIZE_URL}?oauth_token=${percentEncode(token.trim())}`;
}

/**
 * Step 3 of 3-legged OAuth 1.0a:
 * Exchanges the temporary request token + user-entered PIN (`oauth_verifier`)
 * for permanent access credentials (`oauth_token` + `oauth_token_secret`).
 */
export async function accessToken(
  consumerKey: string,
  consumerSecret: string,
  reqToken: string,
  reqTokenSecret: string,
  verifierPin: string,
  options: OAuth1HttpOptions = {}
): Promise<OAuth1AccessTokenResult> {
  const trimmedKey = consumerKey.trim();
  const trimmedSecret = consumerSecret.trim();
  const trimmedToken = reqToken.trim();
  const trimmedTokenSecret = reqTokenSecret.trim();
  const trimmedPin = verifierPin.trim();

  if (!trimmedKey || !trimmedSecret || !trimmedToken || !trimmedTokenSecret || !trimmedPin) {
    throw new FatSecretOAuthError(
      'VALIDATION_ERROR',
      pick('Bağlantıyı tamamlamak için tüm OAuth bilgileri ve PIN gereklidir.', 'All OAuth details and the PIN are required to complete the connection.'),
      400
    );
  }

  const creds: Partial<OAuth1Credentials> = {
    consumerKey: trimmedKey,
    consumerSecret: trimmedSecret,
    oauthToken: trimmedToken,
    oauthTokenSecret: trimmedTokenSecret,
  };

  const signed = signOAuth1Request({
    method: 'POST',
    url: FATSECRET_ACCESS_TOKEN_URL,
    consumerKey: trimmedKey,
    consumerSecret: trimmedSecret,
    token: trimmedToken,
    tokenSecret: trimmedTokenSecret,
    verifier: trimmedPin,
    nonce: options.nonce,
    timestamp: options.timestamp,
  });

  const body = encodeFormParams(signed.oauthParams);
  const res = await fetchWithTimeout(
    FATSECRET_ACCESS_TOKEN_URL,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/x-www-form-urlencoded, text/plain, */*',
      },
      body,
    },
    options,
    creds
  );

  if (!res.ok) {
    if (res.status === 401 || res.status === 403 || isAuthErrorMessage(res.text)) {
      throw new FatSecretOAuthError(
        'AUTH_ERROR',
        getFatSecretAuthInvalidMessage(),
        401
      );
    }
    throw new FatSecretOAuthError(
      'HTTP_ERROR',
      pick(
        `FatSecret erişim jetonu alınamadı (HTTP ${res.status}): ${redactOAuthSecrets(res.text.slice(0, 160), creds)}`,
        `Could not obtain FatSecret access token (HTTP ${res.status}): ${redactOAuthSecrets(res.text.slice(0, 160), creds)}`
      ),
      res.status
    );
  }

  const parsed = parseFormEncodedBody(res.text);
  const oauthToken = (parsed.oauth_token ?? '').trim();
  const oauthTokenSecret = (parsed.oauth_token_secret ?? '').trim();

  if (!oauthToken || !oauthTokenSecret) {
    throw new FatSecretOAuthError(
      'INVALID_RESPONSE',
      pick('FatSecret geçerli bir erişim jetonu döndürmedi.', 'FatSecret did not return a valid access token.'),
      res.status
    );
  }

  return {
    oauthToken,
    oauthTokenSecret,
  };
}

/**
 * Sends a signed OAuth 1.0a POST request to FatSecret's REST server API
 * (`https://platform.fatsecret.com/rest/server.api`) with `format=json`.
 */
export async function signedPost<T = unknown>(
  method: string,
  params: Record<string, string | number | undefined>,
  credentials: OAuth1Credentials,
  options: SignedPostOptions = {}
): Promise<SignedPostResponse<T>> {
  const apiUrl = options.apiUrl ?? FATSECRET_API_URL;
  const bodyParams: Record<string, string> = {
    method,
    format: 'json',
  };

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      bodyParams[key] = String(value);
    }
  }

  const signed = signOAuth1Request({
    method: 'POST',
    url: apiUrl,
    params: bodyParams,
    consumerKey: credentials.consumerKey,
    consumerSecret: credentials.consumerSecret,
    token: credentials.oauthToken,
    tokenSecret: credentials.oauthTokenSecret,
    nonce: options.nonce,
    timestamp: options.timestamp,
  });

  const encodedBody = encodeFormParams(bodyParams);
  const res = await fetchWithTimeout(
    apiUrl,
    {
      method: 'POST',
      headers: {
        Authorization: signed.authorizationHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: encodedBody,
    },
    options,
    credentials
  );

  let parsed: unknown = null;
  if (res.text.trim().length > 0) {
    try {
      parsed = JSON.parse(res.text);
    } catch {
      if (res.status === 401 || res.status === 403 || isAuthErrorMessage(res.text)) {
        throw new FatSecretOAuthError(
          'AUTH_ERROR',
          getFatSecretAuthInvalidMessage(),
          401
        );
      }
      if (res.status === 429) {
        throw new FatSecretOAuthError(
          'RATE_LIMITED',
          `FatSecret HTTP 429: ${redactOAuthSecrets(res.text.slice(0, 160), credentials)}`,
          429
        );
      }
      if (!res.ok) {
        throw new FatSecretOAuthError(
          'HTTP_ERROR',
          `FatSecret HTTP ${res.status}: ${redactOAuthSecrets(res.text.slice(0, 160), credentials)}`,
          res.status
        );
      }
      throw new FatSecretOAuthError(
        'INVALID_RESPONSE',
        pick('FatSecret geçersiz JSON yanıtı döndürdü.', 'FatSecret returned an invalid JSON response.'),
        res.status
      );
    }
  }

  const envelopeError = parseFatSecretErrorEnvelope(parsed, credentials, res.status);
  if (envelopeError) {
    throw envelopeError;
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new FatSecretOAuthError(
        'AUTH_ERROR',
        getFatSecretAuthInvalidMessage(),
        401
      );
    }
    if (res.status === 429) {
      throw new FatSecretOAuthError(
        'RATE_LIMITED',
        pick('FatSecret HTTP 429 istek sınırı aşıldı.', 'FatSecret HTTP 429 rate limit exceeded.'),
        429
      );
    }
    throw new FatSecretOAuthError(
      'HTTP_ERROR',
      pick(`FatSecret HTTP ${res.status} hatası döndürdü.`, `FatSecret returned HTTP ${res.status} error.`),
      res.status
    );
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new FatSecretOAuthError(
      'INVALID_RESPONSE',
      pick('FatSecret boş JSON yanıtı döndürdü.', 'FatSecret returned an empty JSON response.'),
      res.status
    );
  }

  return {
    status: res.status,
    data: parsed as T,
  };
}
