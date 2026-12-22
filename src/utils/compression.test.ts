import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { maybeCompressJsonPayload } from './compression';

test('maybeCompressJsonPayload skips small payloads and gzips large repetitive JSON losslessly', async () => {
  const small = JSON.stringify({ ok: true });
  const smallEncoded = await maybeCompressJsonPayload(small);
  assert.equal(smallEncoded.compressed, false);
  assert.equal(smallEncoded.body, small);

  const large = JSON.stringify({
    digest: Array.from({ length: 1200 }, (_, i) => ({
      file: `src/services/module_${i % 10}/handler_${i}.ts`,
      symbols: ['handleRequest', 'validateInput', 'persistRecord'],
    })),
  });
  const encoded = await maybeCompressJsonPayload(large);
  if (typeof CompressionStream !== 'undefined') {
    assert.equal(encoded.compressed, true);
    assert.ok(encoded.byteLength < encoded.originalByteLength);
    const inflated = zlib.gunzipSync(Buffer.from(encoded.body as Uint8Array)).toString('utf-8');
    assert.equal(inflated, large);
  } else {
    assert.equal(encoded.compressed, false);
    assert.equal(encoded.body, large);
  }
});

test('maybeCompressJsonPayload handles large pseudo-random payloads without deadlocking', async () => {
  let seed = 1337;
  const nextChar = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return String.fromCharCode(97 + (seed % 26));
  };
  const parts: string[] = [];
  for (let i = 0; i < 64_000; i++) {
    parts.push(nextChar());
  }
  const json = JSON.stringify({ blob: parts.join('') });
  const encoded = await maybeCompressJsonPayload(json, 8_192, 3_000);
  assert.ok(encoded.originalByteLength > 64_000);
  if (encoded.compressed) {
    const inflated = zlib.gunzipSync(Buffer.from(encoded.body as Uint8Array)).toString('utf-8');
    assert.equal(inflated, json);
  } else {
    assert.equal(encoded.body, json);
  }
});
