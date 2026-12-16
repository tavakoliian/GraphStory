import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleGenAI } from '@google/genai';
import { streamProjectAnalysisAcrossProviders } from './serverProviders.ts';

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

const dummyAi = new GoogleGenAI({ apiKey: 'test-key' });

test('streamProjectAnalysisAcrossProviders streams OpenAI SSE chunks including final unflushed line', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      sseStream([
        'data: {"choices":[{"delta":{"reasoning_content":"بررسی ساختار"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"{\\"projectTitle\\":\\"دمو\\","}}]}\n',
        // Final line intentionally without trailing newline
        'data: {"choices":[{"delta":{"content":"\\"features\\":[]}"}}]}',
      ]),
      {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }
    );
  }) as typeof fetch;

  try {
    const hints: string[] = [];
    const chunks: string[] = [];
    const result = await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o',
        usedServerFallbackKey: false,
      },
      defaultAiClient: dummyAi,
      prompt: 'test',
      systemInstruction: 'test',
      level: 'low',
      schema: { type: 'object' },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: (h) => {
        if (h) hints.push(h);
      },
      onTextChunk: (c) => chunks.push(c),
    });

    assert.equal(hints[0], 'بررسی ساختار');
    assert.equal(chunks.join(''), '{"projectTitle":"دمو","features":[]}');
    assert.deepEqual(JSON.parse(result), { projectTitle: 'دمو', features: [] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders surfaces inline OpenAI SSE errors instead of returning empty', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      sseStream(['data: {"error":{"message":"Quota exceeded for model"}}\n\n']),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        streamProjectAnalysisAcrossProviders({
          execConfig: {
            provider: 'openai',
            apiKey: 'sk-test',
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4o',
            usedServerFallbackKey: false,
          },
          defaultAiClient: dummyAi,
          prompt: 'test',
          systemInstruction: 'test',
          level: 'low',
          schema: { type: 'object' },
          isAborted: () => false,
          onStartThinking: () => {},
          onThoughtHint: () => {},
          onTextChunk: () => {},
        }),
      /Quota exceeded for model/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders falls back to non-streaming for OpenAI when stream yields empty', async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;
  globalThis.fetch = (async (_url, init) => {
    callCount++;
    const body = JSON.parse(String(init?.body || '{}'));
    if (body.stream === true) {
      return new Response(sseStream(['data: [DONE]\n\n']), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"projectTitle":"فالبک OpenAI","features":[]}' } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o',
        usedServerFallbackKey: false,
      },
      defaultAiClient: dummyAi,
      prompt: 'test',
      systemInstruction: 'test',
      level: 'low',
      schema: { type: 'object' },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
    });

    assert.equal(callCount, 2);
    assert.deepEqual(JSON.parse(result), { projectTitle: 'فالبک OpenAI', features: [] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders retries OpenAI without response_format when 400 rejects it', async () => {
  const originalFetch = globalThis.fetch;
  let seenBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    seenBodies.push(body);
    if (body.response_format) {
      return new Response(
        JSON.stringify({ error: { message: "Invalid parameter: 'response_format' is not supported" } }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"projectTitle":"بدون json_object"}' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'o1-preview',
        usedServerFallbackKey: false,
      },
      defaultAiClient: dummyAi,
      prompt: 'test',
      systemInstruction: 'test',
      level: 'low',
      schema: { type: 'object' },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
    });

    assert.equal(seenBodies.length, 2);
    assert.ok(seenBodies[0].response_format);
    assert.equal(seenBodies[1].response_format, undefined);
    assert.deepEqual(JSON.parse(result), { projectTitle: 'بدون json_object' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders handles Anthropic SSE with prose around JSON and surfaces all errors', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      sseStream([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"بررسی معماری کلود"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"در ادامه خروجی JSON آمده است:\\n```json\\n{\\"projectTitle\\":\\"کلود\\","}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"\\"features\\":[]}\\n```\\nپایان"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );
  }) as typeof fetch;

  try {
    const result = await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'anthropic',
        apiKey: 'sk-ant-test',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-sonnet-4-20250514',
        usedServerFallbackKey: false,
      },
      defaultAiClient: dummyAi,
      prompt: 'test',
      systemInstruction: 'test',
      level: 'low',
      schema: { type: 'object' },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
    });

    assert.deepEqual(JSON.parse(result), { projectTitle: 'کلود', features: [] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders throws Anthropic SSE error even without Anthropic in error message', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      sseStream([
        'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
      ]),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        streamProjectAnalysisAcrossProviders({
          execConfig: {
            provider: 'anthropic',
            apiKey: 'sk-ant-test',
            baseUrl: 'https://api.anthropic.com/v1',
            model: 'claude-sonnet-4-20250514',
            usedServerFallbackKey: false,
          },
          defaultAiClient: dummyAi,
          prompt: 'test',
          systemInstruction: 'test',
          level: 'low',
          schema: { type: 'object' },
          isAborted: () => false,
          onStartThinking: () => {},
          onThoughtHint: () => {},
          onTextChunk: () => {},
        }),
      /Overloaded/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
