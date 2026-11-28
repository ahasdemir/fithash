import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAuthorizationHeader,
  buildSignatureBaseString,
  normalizeBaseUrl,
  normalizeParameters,
  percentEncode,
  signOAuth1Request,
} from '../src/oauth1.js';

describe('oauth1 (RFC 5849 HMAC-SHA1)', () => {
  it('percent-encodes strictly per RFC 3986 including !, \', (, ), * and UTF-8', () => {
    assert.equal(percentEncode('abcABC123-._~'), 'abcABC123-._~');
    assert.equal(percentEncode("hello world!'()*"), 'hello%20world%21%27%28%29%2A');
    assert.equal(percentEncode('a&b=c+d'), 'a%26b%3Dc%2Bd');
    assert.equal(percentEncode('tavuk göğsü'), 'tavuk%20g%C3%B6%C4%9Fs%C3%BC');
  });

  it('normalizes base URL by lowercasing scheme/host and omitting default ports', () => {
    assert.equal(
      normalizeBaseUrl('HTTPS://Platform.FatSecret.COM:443/rest/server.api?method=foods.search#frag'),
      'https://platform.fatsecret.com/rest/server.api'
    );
    assert.equal(
      normalizeBaseUrl('HTTP://Example.COM:80/path'),
      'http://example.com/path'
    );
    assert.equal(
      normalizeBaseUrl('https://example.com:8443/path'),
      'https://example.com:8443/path'
    );
  });

  it('sorts parameters by encoded key, then by encoded value for duplicate keys', () => {
    const normalized = normalizeParameters([
      ['b5', '=%3D'],
      ['a3', 'a'],
      ['c@', ''],
      ['a2', 'r b'],
      ['c2', ''],
      ['a3', '2 q'],
    ]);
    assert.equal(
      normalized,
      'a2=r%20b&a3=2%20q&a3=a&b5=%3D%253D&c%40=&c2='
    );
  });

  it('matches official OAuth 1.0a Appendix A.5.3 HMAC-SHA1 test vector', () => {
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

    assert.equal(result.baseString, expectedBaseString);
    assert.equal(result.signature, 'tR3+Ty81lMeYAr/Fid0kMTYa/WM=');
    assert.match(result.authorizationHeader, /^OAuth /);
    assert.ok(
      result.authorizationHeader.includes('oauth_signature="tR3%2BTy81lMeYAr%2FFid0kMTYa%2FWM%3D"')
    );
  });

  it('matches Twitter OAuth 1.0a POST test vector combining query + form body params', () => {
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

    assert.equal(result.signature, 'hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
    assert.equal(
      result.authorizationHeader,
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

  it('omits oauth_token for 2-legged signing and formats Authorization header cleanly', () => {
    const result = signOAuth1Request({
      method: 'GET',
      url: 'https://platform.fatsecret.com/rest/server.api',
      params: { method: 'foods.search', search_expression: 'oats', format: 'json' },
      consumerKey: 'ckey',
      consumerSecret: 'csecret',
      nonce: 'fixednonce',
      timestamp: 1700000000,
    });

    assert.equal(result.oauthParams.oauth_token, undefined);
    assert.ok(!result.authorizationHeader.includes('oauth_token='));
    assert.ok(result.authorizationHeader.includes('oauth_consumer_key="ckey"'));
    assert.ok(result.authorizationHeader.includes('oauth_signature_method="HMAC-SHA1"'));

    const header = buildAuthorizationHeader({ oauth_b: '2', oauth_a: '1' });
    assert.equal(header, 'OAuth oauth_a="1", oauth_b="2"');

    const base = buildSignatureBaseString('get', 'https://example.com/a', [['x', '1']]);
    assert.equal(base, 'GET&https%3A%2F%2Fexample.com%2Fa&x%3D1');
  });
});
