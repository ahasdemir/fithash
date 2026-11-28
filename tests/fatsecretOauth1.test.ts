import { createHmac } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import {
  FATSECRET_ACCESS_TOKEN_URL,
  FATSECRET_API_URL,
  FATSECRET_AUTH_INVALID_MESSAGE,
  FATSECRET_AUTHORIZE_URL,
  FATSECRET_REQUEST_TOKEN_URL,
  FatSecretOAuthError,
  accessToken,
  authorizeUrl,
  buildAuthorizationHeader,
  buildSignatureBaseString,
  computeHmacSha1Signature,
  hmacSha1,
  normalizeBaseUrl,
  normalizeParameters,
  percentEncode,
  requestToken,
  sha1,
  signOAuth1Request,
  signedPost,
  utf8ToBytes,
} from '../src/services/fatsecret/oauth1';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

describe('Pure TypeScript SHA-1 & HMAC-SHA1 primitives', () => {
  it('matches FIPS 180-4 SHA-1 test vectors byte for byte', () => {
    expect(toHex(sha1(utf8ToBytes('')))).toBe(
      'da39a3ee5e6b4b0d3255bfef95601890afd80709'
    );
    expect(toHex(sha1(utf8ToBytes('abc')))).toBe(
      'a9993e364706816aba3e25717850c26c9cd0d89d'
    );
    expect(
      toHex(
        sha1(
          utf8ToBytes(
            'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'
          )
        )
      )
    ).toBe('84983e441c3bd26ebaae4aa1f95129e5e54670f1');
  });

  it('matches RFC 2202 HMAC-SHA1 test vectors (short and >64-byte keys)', () => {
    // RFC 2202 test case 2: key = "Jefe", data = "what do ya want for nothing?"
    expect(
      toHex(hmacSha1(utf8ToBytes('Jefe'), utf8ToBytes('what do ya want for nothing?')))
    ).toBe('effcdf6ae5eb2fa2d27416d5f184df9c259a7c79');

    // RFC 2202 test case 6: key = 80 bytes of 0xaa (> 64-byte SHA-1 block size)
    const longKey = new Uint8Array(80).fill(0xaa);
    const data = utf8ToBytes('Test Using Larger Than Block-Size Key - Hash Key First');
    expect(toHex(hmacSha1(longKey, data))).toBe(
      'aa4ae5e15272d00e95705637ce8a3b55ed402112'
    );
  });
});

describe('RFC 5849 / RFC 3986 OAuth 1.0a signer', () => {
  it('percent-encodes strictly per RFC 3986 (space as %20, never +, and encodes ! \' ( ) *)', () => {
    expect(percentEncode('abcABC123-._~')).toBe('abcABC123-._~');
    expect(percentEncode("hello world!'()*")).toBe('hello%20world%21%27%28%29%2A');
    expect(percentEncode('a&b=c+d')).toBe('a%26b%3Dc%2Bd');
    expect(percentEncode('tavuk göğsü')).toBe('tavuk%20g%C3%B6%C4%9Fs%C3%BC');
    expect(percentEncode('https://authentication.fatsecret.com/oauth/request_token')).toBe(
      'https%3A%2F%2Fauthentication.fatsecret.com%2Foauth%2Frequest_token'
    );
  });

  it('normalizes base URL by lowercasing scheme/host and stripping default ports, query, and fragment', () => {
    expect(
      normalizeBaseUrl(
        'HTTPS://Platform.FatSecret.COM:443/rest/server.api?method=foods.search#frag'
      )
    ).toBe('https://platform.fatsecret.com/rest/server.api');
    expect(normalizeBaseUrl('HTTP://Example.COM:80/path')).toBe(
      'http://example.com/path'
    );
    expect(normalizeBaseUrl('https://example.com:8443/path')).toBe(
      'https://example.com:8443/path'
    );
  });

  it('sorts parameters per RFC 5849 Section 3.4.1.3.2 by encoded key then encoded value', () => {
    const normalized = normalizeParameters([
      ['b5', '=%3D'],
      ['a3', 'a'],
      ['c@', ''],
      ['a2', 'r b'],
      ['c2', ''],
      ['a3', '2 q'],
    ]);
    expect(normalized).toBe('a2=r%20b&a3=2%20q&a3=a&b5=%3D%253D&c%40=&c2=');
  });

  it('reproduces official RFC 5849 / OAuth 1.0a Appendix A.5.3 signature byte for byte', () => {
    const result = signOAuth1Request({
      method: 'GET',
      url: 'http://photos.example.net/photos?file=vacation.jpg&size=original',
      consumerKey: 'dpf43f3p2l4k3l03',
      consumerSecret: 'kd94hf93k423kf44',
      token: 'nnch734d00sl2jdk',
      tokenSecret: 'pfkkdhi9sl3r4s00',
      nonce: 'kllo9940pd9333jh',
      timestamp: '1191242096',
    });

    const expectedBaseString =
      'GET&http%3A%2F%2Fphotos.example.net%2Fphotos&' +
      'file%3Dvacation.jpg%26oauth_consumer_key%3Ddpf43f3p2l4k3l03' +
      '%26oauth_nonce%3Dkllo9940pd9333jh%26oauth_signature_method%3DHMAC-SHA1' +
      '%26oauth_timestamp%3D1191242096%26oauth_token%3Dnnch734d00sl2jdk' +
      '%26oauth_version%3D1.0%26size%3Doriginal';

    expect(result.baseString).toBe(expectedBaseString);
    expect(result.signature).toBe('tR3+Ty81lMeYAr/Fid0kMTYa/WM=');
    expect(result.authorizationHeader).toContain(
      'oauth_signature="tR3%2BTy81lMeYAr%2FFid0kMTYa%2FWM%3D"'
    );
  });

  it('reproduces RFC 5849 Section 3.4.1.1 / 3.4.2 POST request_token with callback URL encoding', () => {
    const result = signOAuth1Request({
      method: 'POST',
      url: 'https://photos.example.net/initiate',
      consumerKey: 'dpf43f3p2l4k3l03',
      consumerSecret: 'kd94hf93k423kf44',
      callback: 'http://printer.example.com/ready',
      nonce: 'wIjqoS',
      timestamp: '137131200',
    });

    const expectedBaseString =
      'POST&https%3A%2F%2Fphotos.example.net%2Finitiate&' +
      'oauth_callback%3Dhttp%253A%252F%252Fprinter.example.com%252Fready' +
      '%26oauth_consumer_key%3Ddpf43f3p2l4k3l03' +
      '%26oauth_nonce%3DwIjqoS' +
      '%26oauth_signature_method%3DHMAC-SHA1' +
      '%26oauth_timestamp%3D137131200' +
      '%26oauth_version%3D1.0';

    expect(result.baseString).toBe(expectedBaseString);
    expect(result.authorizationHeader).toContain(
      'oauth_callback="http%3A%2F%2Fprinter.example.com%2Fready"'
    );

    // Cross-check byte-for-byte against Node's reference OpenSSL HMAC-SHA1
    const referenceSignature = createHmac('sha1', 'kd94hf93k423kf44&')
      .update(expectedBaseString, 'utf8')
      .digest('base64');
    expect(result.signature).toBe(referenceSignature);
  });

  it('reproduces Twitter OAuth 1.0a POST vector combining query and form body params', () => {
    const result = signOAuth1Request({
      method: 'POST',
      url: 'https://api.twitter.com/1.1/statuses/update.json?include_entities=true',
      params: {
        status: 'Hello Ladies + Gentlemen, a signed OAuth request!',
      },
      consumerKey: 'xvz1evFS4wEEPTGEFPHBog',
      consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
      token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
      tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
      nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
      timestamp: '1318622958',
    });

    expect(result.signature).toBe('hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
    expect(result.authorizationHeader).toBe(
      'OAuth ' +
        'oauth_consumer_key="xvz1evFS4wEEPTGEFPHBog", ' +
        'oauth_nonce="kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg", ' +
        'oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D", ' +
        'oauth_signature_method="HMAC-SHA1", ' +
        'oauth_timestamp="1318622958", ' +
        'oauth_token="370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb", ' +
        'oauth_version="1.0"'
    );
  });

  it('builds base string, signature, and sorted Authorization header cleanly', () => {
    const base = buildSignatureBaseString('post', 'https://example.com/a', [['x', '1']]);
    expect(base).toBe('POST&https%3A%2F%2Fexample.com%2Fa&x%3D1');
    expect(buildAuthorizationHeader({ oauth_b: '2', oauth_a: '1' })).toBe(
      'OAuth oauth_a="1", oauth_b="2"'
    );
    expect(computeHmacSha1Signature(base, 'cs', 'ts')).toBe(
      createHmac('sha1', 'cs&ts').update(base, 'utf8').digest('base64')
    );
  });
});

describe('FatSecret OAuth 1.0a HTTP flow helpers', () => {
  it('requestToken POSTs to request_token with oauth_callback=oob and parses token pair', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        'oauth_token=req_tok_123&oauth_token_secret=req_sec_456&oauth_callback_confirmed=true',
        { status: 200 }
      )
    );

    const res = await requestToken('ck_test', 'cs_test', {
      fetchFn: mockFetch,
      nonce: 'fixednonce',
      timestamp: '1700000000',
    });

    expect(res).toEqual({
      oauthToken: 'req_tok_123',
      oauthTokenSecret: 'req_sec_456',
      callbackConfirmed: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(FATSECRET_REQUEST_TOKEN_URL);
    expect(init?.method).toBe('POST');
    expect(String(init?.body)).toContain('oauth_callback=oob');
    expect(String(init?.body)).toContain('oauth_consumer_key=ck_test');
    expect(String(init?.body)).toContain('oauth_signature_method=HMAC-SHA1');
  });

  it('authorizeUrl formats the FatSecret authorize URL with RFC 3986 encoding', () => {
    expect(authorizeUrl('tok+123/abc=')).toBe(
      `${FATSECRET_AUTHORIZE_URL}?oauth_token=tok%2B123%2Fabc%3D`
    );
  });

  it('accessToken POSTs verifier PIN with request token/secret and returns access credentials', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        'oauth_token=acc_tok_789&oauth_token_secret=acc_sec_012',
        { status: 200 }
      )
    );

    const res = await accessToken(
      'ck_test',
      'cs_test',
      'req_tok_123',
      'req_sec_456',
      '987654',
      { fetchFn: mockFetch, nonce: 'n2', timestamp: '1700000010' }
    );

    expect(res).toEqual({
      oauthToken: 'acc_tok_789',
      oauthTokenSecret: 'acc_sec_012',
    });

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(FATSECRET_ACCESS_TOKEN_URL);
    expect(init?.method).toBe('POST');
    expect(String(init?.body)).toContain('oauth_token=req_tok_123');
    expect(String(init?.body)).toContain('oauth_verifier=987654');
  });

  it('signedPost signs POST to platform.fatsecret.com with format=json and maps invalid signature errors', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ food_entries: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 8, message: 'Invalid signature: cs_secret_val' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const creds = {
      consumerKey: 'ck_val',
      consumerSecret: 'cs_secret_val',
      oauthToken: 'tok_val',
      oauthTokenSecret: 'tok_secret_val',
    };

    const okRes = await signedPost(
      'food_entries.get',
      { date: '20785' },
      creds,
      { fetchFn: mockFetch, nonce: 'n3', timestamp: '1700000020' }
    );
    expect(okRes.status).toBe(200);
    expect(okRes.data).toEqual({ food_entries: null });

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(FATSECRET_API_URL);
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toMatch(/^OAuth /);
    expect(String(init?.body)).toContain('method=food_entries.get');
    expect(String(init?.body)).toContain('format=json');
    expect(String(init?.body)).toContain('date=20785');

    // Second call returns FatSecret error envelope code 8 (Invalid signature) with HTTP 200
    let caught: unknown;
    try {
      await signedPost('food_entries.get', { date: '20785' }, creds, {
        fetchFn: mockFetch,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FatSecretOAuthError);
    expect((caught as FatSecretOAuthError).kind).toBe('AUTH_ERROR');
    expect((caught as FatSecretOAuthError).status).toBe(401);
    expect((caught as FatSecretOAuthError).upstreamCode).toBe(8);
    expect((caught as FatSecretOAuthError).message).toBe(FATSECRET_AUTH_INVALID_MESSAGE);
    expect((caught as FatSecretOAuthError).message).not.toContain('cs_secret_val');
  });
});
