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
    digest: Array.from({ length: 400 }, (_, i) => ({
      file: `src/services/module_${i % 10}/handler.ts`,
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
