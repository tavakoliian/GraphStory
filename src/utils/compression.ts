export interface EncodedPayload {
  body: string | Uint8Array;
  byteLength: number;
  compressed: boolean;
  originalByteLength: number;
}

const DEFAULT_GZIP_THRESHOLD_BYTES = 8 * 1024;
const DEFAULT_COMPRESSION_TIMEOUT_MS = 4_000;

async function gzipBytesDeadlockFree(rawBytes: Uint8Array): Promise<Uint8Array> {
  // Always connect the readable consumer concurrently with writing to avoid
  // Chromium CompressionStream backpressure deadlocks on payloads >= 8 KB.
  if (typeof Blob !== 'undefined' && typeof Blob.prototype.stream === 'function') {
    const inputBytes = new Uint8Array(rawBytes);
    const compressedStream = new Blob([inputBytes])
      .stream()
      .pipeThrough(new CompressionStream('gzip'));
    const compressedBuffer = await new Response(compressedStream).arrayBuffer();
    return new Uint8Array(compressedBuffer);
  }

  const cs = new CompressionStream('gzip');
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  const writePromise = (async () => {
    try {
      await writer.write(new Uint8Array(rawBytes));
      await writer.close();
    } catch (err) {
      await writer.abort(err).catch(() => {});
      throw err;
    }
  })();
  const [compressedBuffer] = await Promise.all([readPromise, writePromise]);
  return new Uint8Array(compressedBuffer);
}

/**
 * Compresses large JSON payloads with native browser gzip (`CompressionStream`)
 * when supported and beneficial, so big project digests upload faster and stay
 * well under reverse-proxy body limits.
 */
export async function maybeCompressJsonPayload(
  jsonString: string,
  thresholdBytes = DEFAULT_GZIP_THRESHOLD_BYTES,
  timeoutMs = DEFAULT_COMPRESSION_TIMEOUT_MS
): Promise<EncodedPayload> {
  const encoder = new TextEncoder();
  const rawBytes = encoder.encode(jsonString);
  const originalByteLength = rawBytes.byteLength;

  if (
    originalByteLength < thresholdBytes ||
    typeof CompressionStream === 'undefined' ||
    typeof Response === 'undefined'
  ) {
    return {
      body: jsonString,
      byteLength: originalByteLength,
      compressed: false,
      originalByteLength,
    };
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const compressedBytes = await Promise.race([
      gzipBytesDeadlockFree(rawBytes),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('COMPRESSION_TIMEOUT')),
          Math.max(250, timeoutMs)
        );
      }),
    ]);

    if (compressedBytes.byteLength > 0 && compressedBytes.byteLength < originalByteLength * 0.92) {
      return {
        body: compressedBytes,
        byteLength: compressedBytes.byteLength,
        compressed: true,
        originalByteLength,
      };
    }
  } catch {
    // Gracefully fall back to plain UTF-8 JSON if browser stream compression fails or stalls
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }

  return {
    body: jsonString,
    byteLength: originalByteLength,
    compressed: false,
    originalByteLength,
  };
}
