import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleGenAI } from '@google/genai';
import {
  formatProviderRuntimeError,
  generateFeatureWalkthroughAcrossProviders,
  streamProjectAnalysisAcrossProviders,
} from './serverProviders.ts';

const dummyAi = new GoogleGenAI({ apiKey: 'test-key' });

test('streamProjectAnalysisAcrossProviders calls OpenAI directly with stream=false and json_object', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: '{"projectTitle":"پروژه تست مستقیم","features":[]}',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const chunks: string[] = [];
    const result = await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'openai/gpt-5',
        usedServerFallbackKey: false,
      },
      defaultAiClient: dummyAi,
      prompt: 'test',
      systemInstruction: 'test',
      level: 'medium',
      schema: { type: 'object' },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: (c) => chunks.push(c),
    });

    assert.equal(capturedBody?.['stream'], false);
    assert.deepEqual(capturedBody?.['response_format'], { type: 'json_object' });
    // Recognizes vendor-prefixed reasoning model (`openai/gpt-5`)
    assert.equal(capturedBody?.['max_completion_tokens'], 16384);
    assert.equal(capturedBody?.['reasoning_effort'], 'medium');
    assert.deepEqual(JSON.parse(result), { projectTitle: 'پروژه تست مستقیم', features: [] });
    assert.equal(chunks.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders retries OpenAI compat params on 400 (response_format, token limit, reasoning_effort)', async () => {
  const originalFetch = globalThis.fetch;
  const seenBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    seenBodies.push(body);
    if (body.response_format) {
      return new Response(
        JSON.stringify({ error: { message: "Invalid parameter: 'response_format' is not supported" } }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }
    if ((body.max_tokens as number) > 4096) {
      return new Response(
        JSON.stringify({ error: { message: 'max_tokens must be less than or equal to 4096' } }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"projectTitle":"سازگار 4096"}' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4',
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

    assert.equal(seenBodies.length, 3);
    assert.deepEqual(seenBodies[0].response_format, { type: 'json_object' });
    assert.equal(seenBodies[1].response_format, undefined);
    assert.equal(seenBodies[2].max_tokens, 4096);
    assert.deepEqual(JSON.parse(result), { projectTitle: 'سازگار 4096' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders repairs truncated OpenAI JSON or runs compact recovery pass', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'length',
              message: { content: 'متن نامعتبر بدون براکت بسته' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content:
                '{"projectTitle":"بازیابی کامل","appSummary":"خلاصه","overviewStoryScript":"داستان","overviewChapters":[],"features":[]}',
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
      schema: { type: 'object' },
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

test('streamProjectAnalysisAcrossProviders gives clear message when OpenAI exhausts tokens on reasoning', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'length', message: { content: '' } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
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
            model: 'gpt-5',
            usedServerFallbackKey: false,
          },
          defaultAiClient: dummyAi,
          prompt: 'test',
          systemInstruction: 'test',
          level: 'high',
          schema: { type: 'object' },
          isAborted: () => false,
          onStartThinking: () => {},
          onThoughtHint: () => {},
          onTextChunk: () => {},
        }),
      /سقف توکن خود را صرف استدلال/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders handles Anthropic direct non-streaming JSON with prose fences', async () => {
  const originalFetch = globalThis.fetch;
  let capturedStreamFlag: unknown;
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as { stream?: unknown };
    capturedStreamFlag = body.stream;
    return new Response(
      JSON.stringify({
        stop_reason: 'end_turn',
        content: [
          {
            type: 'text',
            text: 'در ادامه خروجی:\n```json\n{"projectTitle":"کلود مستقیم","features":[]}\n```',
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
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

    assert.equal(capturedStreamFlag, false);
    assert.deepEqual(JSON.parse(result), { projectTitle: 'کلود مستقیم', features: [] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders calls Gemini 4 interactions with stream=false', async () => {
  let capturedStreamOption: unknown;
  const mockGeminiAi = {
    interactions: {
      create: async (args: Record<string, unknown>) => {
        capturedStreamOption = args.stream;
        return {
          output_text: '{"projectTitle":"جمینای مستقیم","features":[]}',
        };
      },
    },
  } as unknown as GoogleGenAI;

  const result = await streamProjectAnalysisAcrossProviders({
    execConfig: {
      provider: 'gemini',
      apiKey: 'AIzaTest',
      baseUrl: '',
      model: 'gemini-4-hydrogen',
      usedServerFallbackKey: true,
    },
    defaultAiClient: mockGeminiAi,
    prompt: 'test',
    systemInstruction: 'test',
    level: 'medium',
    schema: { type: 'object' },
    isAborted: () => false,
    onStartThinking: () => {},
    onThoughtHint: () => {},
    onTextChunk: () => {},
  });

  assert.equal(capturedStreamOption, false);
  assert.deepEqual(JSON.parse(result), { projectTitle: 'جمینای مستقیم', features: [] });
});

test('generateFeatureWalkthroughAcrossProviders caps OpenAI reasoning_effort and disables streaming', async () => {
  const originalFetch = globalThis.fetch;
  let seenBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_url, init) => {
    seenBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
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
    const result = await generateFeatureWalkthroughAcrossProviders({
      execConfig: {
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-5',
        usedServerFallbackKey: false,
      },
      defaultAiClient: dummyAi,
      prompt: 'test feature',
      systemInstruction: 'test',
      level: 'medium',
      schema: { type: 'object' },
    });

    assert.equal(seenBody?.['stream'], false);
    assert.equal(seenBody?.['reasoning_effort'], 'low');
    assert.equal(JSON.parse(result).featureId, 'auth');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('formatProviderRuntimeError returns HTTP 504 on timeout errors instead of 500', () => {
  const err = new Error('اتصال به سرور OpenAI بیش از حد طول کشید (180 ثانیه).');
  const formatted = formatProviderRuntimeError('openai', err, 'sk-test');
  assert.equal(formatted.status, 504);
  assert.match(formatted.message, /OpenAI/);
});

test('streamProjectAnalysisAcrossProviders fails over from gemini-4-hydrogen 503 to gemini-3.5-flash-lite cleanly', async () => {
  const calledModels: string[] = [];
  const statusHints: string[] = [];
  const mockGeminiAi = {
    interactions: {
      create: async (args: Record<string, unknown>) => {
        const m = String(args.model);
        calledModels.push(m);
        if (m === 'gemini-4-hydrogen') {
          throw new Error('503 UNAVAILABLE: This model is currently experiencing high demand.');
        }
        return {
          output_text: '{"projectTitle":"پاسخ جایگزین جمینای","features":[]}',
        };
      },
    },
  } as unknown as GoogleGenAI;

  const result = await streamProjectAnalysisAcrossProviders({
    execConfig: {
      provider: 'gemini',
      apiKey: 'AIzaTest',
      baseUrl: '',
      model: 'gemini-4-hydrogen',
      usedServerFallbackKey: true,
    },
    defaultAiClient: mockGeminiAi,
    prompt: 'test',
    systemInstruction: 'test',
    level: 'medium',
    schema: { type: 'object' },
    isAborted: () => false,
    onStartThinking: () => {},
    onThoughtHint: () => {},
    onTextChunk: () => {},
    onStatusHint: (h) => statusHints.push(h),
  });

  assert.deepEqual(calledModels, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  assert.equal(JSON.parse(result).projectTitle, 'پاسخ جایگزین جمینای');
  assert.ok(statusHints.some((h) => h.includes('gemini-3.5-flash-lite')));
});

test('streamProjectAnalysisAcrossProviders retries OpenAI without response_format when initial content is empty', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length === 1) {
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: '{"featureId":"f1","featureTitle":"تست بازیابی","steps":[]}',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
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
      level: 'medium',
      schema: { type: 'object' },
    });

    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0].response_format, { type: 'json_object' });
    assert.equal(bodies[1].response_format, undefined);
    assert.equal(JSON.parse(result).featureTitle, 'تست بازیابی');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders extracts OpenAI tool_calls arguments or parsed fallback JSON', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                {
                  function: {
                    arguments: '{"featureId":"tc1","featureTitle":"خروجی ابزار","steps":[]}',
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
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
    });

    assert.equal(JSON.parse(result).featureTitle, 'خروجی ابزار');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders surfaces clear error on OpenAI content_filter instead of silent empty string', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'content_filter', message: { content: null } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        generateFeatureWalkthroughAcrossProviders({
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
          level: 'medium',
          schema: { type: 'object' },
        }),
      /content_filter/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

