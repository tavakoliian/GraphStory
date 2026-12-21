export interface EncodedPayload {
  body: string | Uint8Array;
  byteLength: number;
  compressed: boolean;
  originalByteLength: number;
}

const DEFAULT_GZIP_THRESHOLD_BYTES = 8 * 1024;

/**
 * Compresses large JSON payloads with native browser gzip (`CompressionStream`)
 * when supported and beneficial, so big project digests upload faster and stay
 * well under reverse-proxy body limits.
 */
export async function maybeCompressJsonPayload(
  jsonString: string,
  thresholdBytes = DEFAULT_GZIP_THRESHOLD_BYTES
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

  try {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    await writer.write(rawBytes);
    await writer.close();
    const compressedBuffer = await new Response(cs.readable).arrayBuffer();
    const compressedBytes = new Uint8Array(compressedBuffer);

    if (compressedBytes.byteLength > 0 && compressedBytes.byteLength < originalByteLength * 0.92) {
      return {
        body: compressedBytes,
        byteLength: compressedBytes.byteLength,
        compressed: true,
        originalByteLength,
      };
    }
  } catch {
    // Gracefully fall back to plain UTF-8 JSON if browser stream compression fails
  }

  return {
    body: jsonString,
    byteLength: originalByteLength,
    compressed: false,
    originalByteLength,
  };
}
