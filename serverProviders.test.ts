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
    assert.equal((seenBodies[0].response_format as { type?: string }).type, 'json_object');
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

test('streamProjectAnalysisAcrossProviders recovers when OpenAI stream is truncated due to token limit', async () => {
  const originalFetch = globalThis.fetch;
  let callIndex = 0;
  globalThis.fetch = (async (_url, init) => {
    callIndex++;
    const body = JSON.parse(String(init?.body || '{}')) as {
      response_format?: { type?: string };
      stream?: boolean;
    };
    if (body.response_format?.type === 'json_schema') {
      return new Response(
        JSON.stringify({ error: { message: 'json_schema is not supported by this endpoint' } }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }
    if (body.stream === true) {
      return new Response(
        sseStream([
          'data: {"choices":[{"delta":{"content":"{\\"projectTitle\\":\\"پروژه تست\\",\\"appSummary\\":\\"خلاصه\\","}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"\\"features\\":[{\\"id\\":\\"a\\",\\"title\\":\\"ف\\"}"},"finish_reason":"length"}]}\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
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
      schema: {
        type: 'object',
        properties: { projectTitle: { type: 'string' }, appSummary: { type: 'string' }, features: { type: 'array' } },
        required: ['projectTitle', 'appSummary', 'features'],
      },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
    });

    assert.equal(callIndex, 1); // Starts directly with json_object on stream and repairs truncated JSON without extra roundtrip!
    const parsed = JSON.parse(result);
    assert.equal(parsed.projectTitle, 'پروژه تست');
    assert.equal(parsed.features.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders retries non-streaming OpenAI recovery when stream sends completely unparseable text', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body || '{}')) as { stream?: boolean };
    if (body.stream === true) {
      return new Response(
        sseStream([
          'data: {"choices":[{"delta":{"content":"پاسخ متنی خراب بدون براکت"},"finish_reason":"stop"}]}\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: '{"projectTitle":"بازیابی کامل","appSummary":"خلاصه","overviewStoryScript":"داستان","overviewChapters":[],"features":[]}',
            },
          },
        ],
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
      schema: {
        type: 'object',
        properties: { projectTitle: { type: 'string' } },
        required: ['projectTitle'],
      },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
    });

    assert.equal(calls, 2);
    assert.equal(JSON.parse(result).projectTitle, 'بازیابی کامل');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders recovers via non-streaming fallback when OpenAI stream stalls without text', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let canceledHungStream = false;

  globalThis.fetch = (async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body || '{}')) as { stream?: boolean };
    if (body.stream === true) {
      // Simulate SSE connection opening with an initial reasoning chunk, then stalling indefinitely
      const encoder = new TextEncoder();
      const hungStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"بررسی اولیه"}}]}\n\n')
          );
          // Intentionally keep stream open with no text tokens
        },
        cancel() {
          canceledHungStream = true;
        },
      });
      return new Response(hungStream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }

    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content:
                '{"projectTitle":"بازیابی از توقف استریم","appSummary":"خلاصه","overviewStoryScript":"داستان","overviewChapters":[],"features":[]}',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const statusHints: string[] = [];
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
      schema: {
        type: 'object',
        properties: { projectTitle: { type: 'string' } },
        required: ['projectTitle'],
      },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
      onStatusHint: (hint) => statusHints.push(hint),
      streamTimeouts: {
        connectTimeoutMs: 300,
        firstTextTimeoutMs: 50,
        idleChunkTimeoutMs: 40,
        fallbackTimeoutMs: 500,
      },
    });

    assert.equal(calls, 2);
    assert.equal(canceledHungStream, true);
    assert.equal(JSON.parse(result).projectTitle, 'بازیابی از توقف استریم');
    assert.ok(
      statusHints.some((h) => /تأخیر|مستقیم/.test(h)),
      `Expected stall recovery status hint, got: ${JSON.stringify(statusHints)}`
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders keeps SSE alive past firstTextTimeoutMs while OpenAI thinking chunks stream', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const encoder = new TextEncoder();
    const slowThinkingStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"مرحله ۱"}}]}\n\n')
        );
        await new Promise((r) => setTimeout(r, 35));
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"مرحله ۲"}}]}\n\n')
        );
        await new Promise((r) => setTimeout(r, 35));
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"delta":{"content":"{\\"projectTitle\\":\\"پاسخ پس از استدلال\\",\\"features\\":[]}"},"finish_reason":"stop"}]}\n\n'
          )
        );
        controller.close();
      },
    });
    return new Response(slowThinkingStream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof fetch;

  try {
    const result = await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-5',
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
      streamTimeouts: {
        connectTimeoutMs: 300,
        firstTextTimeoutMs: 45, // Total thinking elapsed ~70ms > 45ms, saved by hasReceivedThinking!
        idleChunkTimeoutMs: 120,
        fallbackTimeoutMs: 300,
      },
    });

    assert.equal(JSON.parse(result).projectTitle, 'پاسخ پس از استدلال');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('generateFeatureWalkthroughAcrossProviders streams OpenAI and recovers via non-streaming on stall', async () => {
  const { generateFeatureWalkthroughAcrossProviders } = await import('./serverProviders.ts');
  const originalFetch = globalThis.fetch;
  let calls = 0;

  globalThis.fetch = (async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body || '{}')) as { stream?: boolean };
    if (body.stream === true) {
      const hungStream = new ReadableStream<Uint8Array>({
        start() {
          // Hang silently without any bytes
        },
      });
      return new Response(hungStream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }

    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content:
                '{"featureId":"auth","featureTitle":"احراز هویت","entryPointSummary":"ورود","completionSummary":"موفق","fullAudioScript":"داستان","steps":[]}',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const hints: string[] = [];
    const result = await generateFeatureWalkthroughAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o',
        usedServerFallbackKey: false,
      },
      defaultAiClient: dummyAi,
      prompt: 'test feature',
      systemInstruction: 'test',
      level: 'low',
      schema: { type: 'object' },
      onStatusHint: (h) => hints.push(h),
      streamTimeouts: {
        connectTimeoutMs: 250,
        firstTextTimeoutMs: 40,
        idleChunkTimeoutMs: 40,
        fallbackTimeoutMs: 300,
      },
    });

    assert.equal(calls, 2);
    assert.equal(JSON.parse(result).featureId, 'auth');
    assert.ok(hints.some((h) => /تأخیر|مستقیم/.test(h)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('formatProviderRuntimeError returns HTTP 504 on timeout errors instead of 500', async () => {
  const { formatProviderRuntimeError } = await import('./serverProviders.ts');
  const err = new Error('اتصال به سرور OpenAI بیش از حد طول کشید (95 ثانیه).');
  const formatted = formatProviderRuntimeError('openai', err, 'sk-test');
  assert.equal(formatted.status, 504);
  assert.match(formatted.message, /OpenAI/);
});


