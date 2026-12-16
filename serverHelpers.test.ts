import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFriendlyGeminiError, sanitizeApiKey } from './serverHelpers.ts';

test('sanitizeApiKey trims whitespace, strips matching quotes, and rejects placeholders', () => {
  assert.equal(sanitizeApiKey('  "AIzaTest123"  '), 'AIzaTest123');
  assert.equal(sanitizeApiKey("'AIzaSingle456'"), 'AIzaSingle456');
  assert.equal(sanitizeApiKey('MY_GEMINI_API_KEY'), undefined);
  assert.equal(sanitizeApiKey('   '), undefined);
  assert.equal(sanitizeApiKey(undefined), undefined);
});

test('extractFriendlyGeminiError distinguishes missing key, location block, invalid key, and 503', () => {
  const missing = extractFriendlyGeminiError(new Error('403 Forbidden'), undefined);
  assert.equal(missing.status, 500);
  assert.match(missing.message, /تنظیم نشده/);

  const geo = extractFriendlyGeminiError(
    new Error('403 PERMISSION_DENIED: User location is not supported for the API use.'),
    'AIzaKey'
  );
  assert.equal(geo.status, 403);
  assert.match(geo.message, /VPN/);
  assert.match(geo.message, /location is not supported/);

  const invalid = extractFriendlyGeminiError(
    new Error('400 API_KEY_INVALID: API key not valid.'),
    'AIzaKey'
  );
  assert.equal(invalid.status, 403);
  assert.match(invalid.message, /معتبر نیست/);

  const busy = extractFriendlyGeminiError(
    new Error('503 gemini-4-hydrogen is currently experiencing high demand'),
    'AIzaKey'
  );
  assert.equal(busy.status, 503);
});
