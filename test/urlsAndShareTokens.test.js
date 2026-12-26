'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeBaseUrl, buildUrl, frontendUrl } = require('../utils/urls');
const {
  hashShareToken,
  generateShareToken,
  validateShareDuration,
} = require('../utils/shareTokens');
const { isAuthorizedCronRequest } = require('../utils/cronAuth');

test('normalizeBaseUrl strips trailing slashes', () => {
  assert.equal(normalizeBaseUrl('https://example.com/'), 'https://example.com');
  assert.equal(normalizeBaseUrl('https://example.com///'), 'https://example.com');
  assert.equal(normalizeBaseUrl('https://example.com'), 'https://example.com');
  assert.equal(normalizeBaseUrl(''), 'http://localhost:3000');
  assert.equal(normalizeBaseUrl(undefined), 'http://localhost:3000');
});

test('share and reset URLs never contain a double slash', () => {
  const env = { FRONTEND_URL: 'https://cachet-frontend.vercel.app/' };
  assert.equal(
    frontendUrl('/share/abc123', env),
    'https://cachet-frontend.vercel.app/share/abc123'
  );
  assert.equal(
    frontendUrl('/reset-password/abc123', env),
    'https://cachet-frontend.vercel.app/reset-password/abc123'
  );
  assert.equal(buildUrl('https://example.com/', '/share/x'), 'https://example.com/share/x');
});

test('share tokens are hashed for storage and unique', () => {
  const token = generateShareToken();
  assert.equal(token.length, 64);
  assert.notEqual(hashShareToken(token), token);
  assert.equal(hashShareToken(token), hashShareToken(token));
  assert.notEqual(generateShareToken(), generateShareToken());
});

test('share durations are whitelisted to 1/24/168/720 hours', () => {
  assert.equal(validateShareDuration(undefined), 24);
  assert.equal(validateShareDuration(1), 1);
  assert.equal(validateShareDuration('24'), 24);
  assert.equal(validateShareDuration(168), 168);
  assert.equal(validateShareDuration(720), 720);
  for (const bad of [0, 2, 48, -1, 1.5, 'abc', 100000]) {
    assert.equal(validateShareDuration(bad), null);
  }
});

test('cron authorization requires the exact bearer secret', () => {
  const env = { CRON_SECRET: 'test-secret-value' };
  assert.equal(
    isAuthorizedCronRequest({ headers: { authorization: 'Bearer test-secret-value' } }, env),
    true
  );
  assert.equal(
    isAuthorizedCronRequest({ headers: { authorization: 'Bearer wrong' } }, env),
    false
  );
  assert.equal(isAuthorizedCronRequest({ headers: {} }, env), false);
  assert.equal(
    isAuthorizedCronRequest({ headers: { authorization: 'Bearer test-secret-value' } }, {}),
    false
  );
});
