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

function findWavDataChunk(buf: Buffer): { dataOffset: number; dataSize: number } | null {
  if (buf.length < 12) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    if (chunkId === "data") {
      // OpenAI streaming WAV sometimes uses 0xFFFFFFFF sentinel size; clamp to actual buffer length
      const available = buf.length - chunkDataStart;
      const safeSize =
        chunkSize === 0 || chunkSize === 0xffffffff || chunkDataStart + chunkSize > buf.length
          ? available
          : chunkSize;
      return { dataOffset: chunkDataStart, dataSize: safeSize };
    }
    const nextOffset = chunkDataStart + chunkSize + (chunkSize % 2);
    if (nextOffset <= offset || nextOffset > buf.length) break;
    offset = nextOffset;
  }
  return null;
}

function buildStandardWavHeader(template: Buffer, totalPcmBytes: number): Buffer {
  const header = Buffer.alloc(44);
  const riffValid =
    template.length >= 44 &&
    template.toString("ascii", 0, 4) === "RIFF" &&
    template.toString("ascii", 8, 12) === "WAVE";

  if (!riffValid) {
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + totalPcmBytes, 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(24000, 24);
    header.writeUInt32LE(48000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(totalPcmBytes, 40);
    return header;
  }

  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 24000;
  let byteRate = 48000;
  let blockAlign = 2;
  let bitsPerSample = 16;

  let offset = 12;
  while (offset + 8 <= template.length) {
    const chunkId = template.toString("ascii", offset, offset + 4);
    const chunkSize = template.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === "fmt " && chunkSize >= 16 && chunkStart + 16 <= template.length) {
      audioFormat = template.readUInt16LE(chunkStart);
      numChannels = template.readUInt16LE(chunkStart + 2);
      sampleRate = template.readUInt32LE(chunkStart + 4);
      byteRate = template.readUInt32LE(chunkStart + 8);
      blockAlign = template.readUInt16LE(chunkStart + 12);
      bitsPerSample = template.readUInt16LE(chunkStart + 14);
      break;
    }
    const nextOffset = chunkStart + chunkSize + (chunkSize % 2);
    if (nextOffset <= offset || nextOffset > template.length) break;
    offset = nextOffset;
  }

  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + totalPcmBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(audioFormat, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(totalPcmBytes, 40);
  return header;
}

export function mergeWavBuffers(buffers: Buffer[]): Buffer {
  if (buffers.length === 0) return Buffer.alloc(0);
  if (buffers.length === 1) return buffers[0];
  const pcmParts = buffers.map((buf) => {
    const found = findWavDataChunk(buf);
    if (found) {
      return buf.subarray(found.dataOffset, found.dataOffset + found.dataSize);
    }
    return buf.length >= 44 ? buf.subarray(44) : Buffer.alloc(0);
  });
  const totalPcmBytes = pcmParts.reduce((sum, part) => sum + part.length, 0);
  const template = buffers.find((buf) => buf.length >= 44) ?? Buffer.alloc(0);
  const header = buildStandardWavHeader(template, totalPcmBytes);
  return Buffer.concat([header, ...pcmParts]);
}
