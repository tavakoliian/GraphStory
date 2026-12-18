export function cleanTextForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hardSplitLongSegment(segment: string, maxChars: number): string[] {
  const parts: string[] = [];
  let remaining = segment.trim();

  while (remaining.length > maxChars) {
    let breakIdx = -1;
    const searchFrom = Math.min(maxChars, remaining.length - 1);
    for (let i = searchFrom; i > 0; i--) {
      if (/\s/.test(remaining[i])) {
        breakIdx = i;
        break;
      }
    }
    if (breakIdx <= 0) {
      parts.push(remaining.slice(0, maxChars));
      remaining = remaining.slice(maxChars);
    } else {
      parts.push(remaining.slice(0, breakIdx).trimEnd());
      remaining = remaining.slice(breakIdx + 1).trimStart();
    }
  }
  if (remaining.trim().length > 0) {
    parts.push(remaining.trim());
  }
  return parts;
}

export function chunkCleanedSpeech(cleaned: string, maxChars = 1100): string[] {
  if (cleaned.length <= maxChars) return [cleaned];

  const sentences = cleaned.split(/(?<=[.!؟\n])\s+/);
  const segments: string[] = [];
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      segments.push(...hardSplitLongSegment(sentence, maxChars));
    } else {
      segments.push(sentence);
    }
  }

  const chunks: string[] = [];
  let current = "";

  for (const segment of segments) {
    if ((current + " " + segment).trim().length > maxChars && current.trim().length > 0) {
      chunks.push(current.trim());
      current = segment;
    } else {
      current = (current + " " + segment).trim();
    }
  }
  if (current.trim().length > 0) {
    chunks.push(current.trim());
  }
  return chunks.length > 0 ? chunks : [cleaned.slice(0, maxChars)];
}

export function splitSpeechChunks(text: string, maxChars = 1100): string[] {
  return chunkCleanedSpeech(cleanTextForSpeech(text), maxChars);
}

export function getSpeakableSpeechChunks(text: string, maxChars = 1100): string[] {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) return [];
  return chunkCleanedSpeech(cleaned, maxChars);
}

export function mergeWavBuffers(buffers: Buffer[]): Buffer {
  if (buffers.length === 0) return Buffer.alloc(0);
  if (buffers.length === 1) return buffers[0];
  const pcmParts = buffers.map((buf) =>
    buf.length >= 44 ? buf.subarray(44) : Buffer.alloc(0)
  );
  const totalPcmBytes = pcmParts.reduce((sum, part) => sum + part.length, 0);

  const header = Buffer.alloc(44);
  const template = buffers.find((buf) => buf.length >= 44);
  if (template) {
    template.copy(header, 0, 0, 44);
  }
  header.writeUInt32LE(36 + totalPcmBytes, 4);
  header.writeUInt32LE(totalPcmBytes, 40);

  return Buffer.concat([header, ...pcmParts]);
}
