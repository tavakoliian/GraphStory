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

    assert.equal(seenBodies.length, 3);
    assert.deepEqual(seenBodies[0].response_format, { type: 'json_object' });
    assert.equal(seenBodies[0].max_tokens, 16384);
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
    assert.equal(seenBody?.['reasoning_effort'], 'medium');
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
  assert.ok(statusHints.some((h) => h.includes('ترافیک یا شلوغی')));
  assert.ok(!statusHints.some((h) => h.includes('مهلت')));
});

test('Gemini 4 non-streaming interactions omit thinking_summaries, pass AbortSignal, and use realistic timeout_ms budgets', async () => {
  const captured: Array<{ args: Record<string, unknown>; options?: Record<string, unknown> }> = [];
  const mockGeminiAi = {
    interactions: {
      create: async (args: Record<string, unknown>, options?: Record<string, unknown>) => {
        captured.push({ args, options });
        return {
          output_text: '{"projectTitle":"تست بودجه","features":[]}',
        };
      },
    },
  } as unknown as GoogleGenAI;

  for (const [level, expectedMs] of [
    ['low', 120_000],
    ['medium', 240_000],
    ['high', 300_000],
  ] as const) {
    captured.length = 0;
    await streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'gemini',
        apiKey: 'AIzaTest',
        baseUrl: '',
        model: 'gemini-4-helium',
        usedServerFallbackKey: true,
      },
      defaultAiClient: mockGeminiAi,
      prompt: 'test',
      systemInstruction: 'test',
      level,
      schema: { type: 'object' },
      isAborted: () => false,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
    });

    assert.equal(captured.length, 1);
    const genCfg = captured[0].args.generation_config as Record<string, unknown>;
    assert.equal(genCfg.thinking_level, level);
    assert.equal(genCfg.thinking_summaries, undefined);
    assert.equal(captured[0].args.stream, false);
    assert.equal(captured[0].options?.timeout_ms, expectedMs);
    assert.ok(captured[0].options?.signal instanceof AbortSignal);
    assert.equal((captured[0].options?.signal as AbortSignal).aborted, false);
  }

  // Explicit fallbackTimeoutMs (e.g. map-reduce chunk cap) still clamps Gemini 4
  captured.length = 0;
  await streamProjectAnalysisAcrossProviders({
    execConfig: {
      provider: 'gemini',
      apiKey: 'AIzaTest',
      baseUrl: '',
      model: 'gemini-4-helium',
      usedServerFallbackKey: true,
    },
    defaultAiClient: mockGeminiAi,
    prompt: 'test',
    systemInstruction: 'test',
    level: 'high',
    schema: { type: 'object' },
    isAborted: () => false,
    onStartThinking: () => {},
    onThoughtHint: () => {},
    onTextChunk: () => {},
    streamTimeouts: { fallbackTimeoutMs: 180_000 },
  });
  assert.equal(captured[0].options?.timeout_ms, 180_000);

  // Walkthrough helper forwards full Gemini 4 budget instead of clamping to 180s
  captured.length = 0;
  await generateFeatureWalkthroughAcrossProviders({
    execConfig: {
      provider: 'gemini',
      apiKey: 'AIzaTest',
      baseUrl: '',
      model: 'gemini-4-helium',
      usedServerFallbackKey: true,
    },
    defaultAiClient: mockGeminiAi,
    prompt: 'test feature',
    systemInstruction: 'test',
    level: 'high',
    schema: { type: 'object' },
  });
  assert.equal(captured[0].options?.timeout_ms, 300_000);
});

test('Gemini 4 timeout aborts the underlying signal and emits distinct timeout failover hint', async () => {
  const signals: AbortSignal[] = [];
  const calledModels: string[] = [];
  const statusHints: string[] = [];

  const mockGeminiAi = {
    interactions: {
      create: async (args: Record<string, unknown>, options?: Record<string, unknown>) => {
        const m = String(args.model);
        calledModels.push(m);
        if (options?.signal instanceof AbortSignal) {
          signals.push(options.signal);
        }
        if (m === 'gemini-4-helium') {
          return new Promise(() => {
            // simulate hung request
          });
        }
        return {
          output_text: '{"projectTitle":"جایگزین پس از تایم‌اوت","features":[]}',
        };
      },
    },
  } as unknown as GoogleGenAI;

  const result = await streamProjectAnalysisAcrossProviders({
    execConfig: {
      provider: 'gemini',
      apiKey: 'AIzaTest',
      baseUrl: '',
      model: 'gemini-4-helium',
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
    streamTimeouts: { fallbackTimeoutMs: 60 },
  });

  assert.deepEqual(calledModels, ['gemini-4-helium', 'gemini-3.5-flash-lite']);
  assert.equal(signals[0]?.aborted, true);
  assert.equal(JSON.parse(result).projectTitle, 'جایگزین پس از تایم‌اوت');
  assert.ok(statusHints.some((h) => h.includes('مهلت') && h.includes('پاسخ نداد')));
  assert.ok(!statusHints.some((h) => h.includes('ترافیک یا شلوغی')));
});

test('Gemini 4 aborts underlying request without failing over when caller cancels job', async () => {
  let aborted = false;
  let capturedSignal: AbortSignal | undefined;
  const calledModels: string[] = [];

  const mockGeminiAi = {
    interactions: {
      create: async (args: Record<string, unknown>, options?: Record<string, unknown>) => {
        calledModels.push(String(args.model));
        if (options?.signal instanceof AbortSignal) {
          capturedSignal = options.signal;
        }
        aborted = true;
        return new Promise(() => {
          // hang until pollAbort fires
        });
      },
    },
  } as unknown as GoogleGenAI;

  await assert.rejects(() =>
    streamProjectAnalysisAcrossProviders({
      execConfig: {
        provider: 'gemini',
        apiKey: 'AIzaTest',
        baseUrl: '',
        model: 'gemini-4-helium',
        usedServerFallbackKey: true,
      },
      defaultAiClient: mockGeminiAi,
      prompt: 'test',
      systemInstruction: 'test',
      level: 'low',
      schema: { type: 'object' },
      isAborted: () => aborted,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
    })
  );

  assert.deepEqual(calledModels, ['gemini-4-helium']);
  assert.equal(capturedSignal?.aborted, true);
});

test('formatProviderRuntimeError returns HTTP 504 on Gemini timeout errors instead of 500', () => {
  const err = new Error('دریافت پاسخ از مدل gemini-4-helium بیش از حد طول کشید (120 ثانیه).');
  const formatted = formatProviderRuntimeError('gemini', err, 'AIzaTest');
  assert.equal(formatted.status, 504);
  assert.match(formatted.message, /gemini-4-helium/);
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

import { synthesizeSpeechWithOpenAi } from './serverProviders.ts';

test('streamProjectAnalysisAcrossProviders falls back to /v1/responses on Responses-only errors and ignores reasoning items', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];
  globalThis.fetch = (async (url) => {
    calledUrls.push(String(url));
    if (String(url).endsWith('/chat/completions')) {
      return new Response(
        JSON.stringify({
          error: { message: 'This model is only supported in v1/responses and not in v1/chat/completions.' },
        }),
        { status: 404, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        status: 'completed',
        output: [
          {
            type: 'reasoning',
            content: [{ type: 'summary_text', text: 'internal thought without json' }],
          },
          {
            type: 'message',
            content: [{ type: 'output_text', text: '{"projectTitle":"مدل Responses","features":[]}' }],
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
        model: 'gpt-5-preview-custom',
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
      onTextChunk: () => {},
    });

    assert.deepEqual(calledUrls, [
      'https://api.openai.com/v1/chat/completions',
      'https://api.openai.com/v1/responses',
    ]);
    assert.deepEqual(JSON.parse(result), { projectTitle: 'مدل Responses', features: [] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sendOpenAiChatRequest does not strip response_format when only reasoning_effort is unsupported and clamps exact token limit', async () => {
  const originalFetch = globalThis.fetch;
  const seenBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    seenBodies.push(body);
    if (body.reasoning_effort) {
      return new Response(
        JSON.stringify({
          error: { message: "Unsupported parameter: 'reasoning_effort' is not supported." },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }
    if ((body.max_completion_tokens as number) > 2048) {
      return new Response(
        JSON.stringify({
          error: { message: 'max_completion_tokens supports at most 2048 for this deployment' },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: '{"projectTitle":"دقیق","features":[]}' } }],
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
    });

    assert.equal(seenBodies.length, 3);
    assert.deepEqual(seenBodies[1].response_format, { type: 'json_object' });
    assert.equal(seenBodies[1].reasoning_effort, undefined);
    assert.equal(seenBodies[2].max_completion_tokens, 2048);
    assert.deepEqual(seenBodies[2].response_format, { type: 'json_object' });
    assert.equal(JSON.parse(result).projectTitle, 'دقیق');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamProjectAnalysisAcrossProviders downgrades reasoning_effort from high to low on finish_reason=length retry', async () => {
  const originalFetch = globalThis.fetch;
  const efforts: Array<unknown> = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    efforts.push(body.reasoning_effort);
    if (efforts.length === 1) {
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'length', message: { content: '' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: '{"projectTitle":"موفق با تلاش دوم","features":[]}' },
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
    });

    assert.deepEqual(efforts, ['high', 'low']);
    assert.equal(JSON.parse(result).projectTitle, 'موفق با تلاش دوم');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('synthesizeSpeechWithOpenAi calls /audio/speech with gpt-4o-mini-tts, falls back to tts-1 with classic voice mapping, and requires OpenAI key', async () => {
  await assert.rejects(
    () =>
      synthesizeSpeechWithOpenAi({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: undefined,
        text: 'سلام دنیا',
      }),
    /کلید API برای سرویس OpenAI تنظیم نشده است/
  );

  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fakeWav = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\xc0\x5d\x00\x00\x80\xbb\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00', 'binary');

  globalThis.fetch = (async (url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    calls.push({ url: String(url), body });
    if (body.model === 'gpt-4o-mini-tts') {
      return new Response(
        JSON.stringify({ error: { message: 'The model gpt-4o-mini-tts does not exist' } }),
        { status: 404, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(fakeWav, { status: 200, headers: { 'content-type': 'audio/wav' } });
  }) as typeof fetch;

  try {
    const res = await synthesizeSpeechWithOpenAi({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-openai-123',
      text: 'سلام به دنیای معماری نرم‌افزار',
      voice: 'coral',
      style: 'Warm Persian narrator',
    });

    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.openai.com/v1/audio/speech');
    assert.equal(calls[0].body.model, 'gpt-4o-mini-tts');
    assert.equal(calls[0].body.voice, 'coral');
    assert.equal(calls[0].body.instructions, 'Warm Persian narrator');

    assert.equal(calls[1].body.model, 'tts-1');
    assert.equal(calls[1].body.voice, 'nova'); // coral -> nova for legacy tts-1
    assert.equal(calls[1].body.instructions, undefined);

    assert.equal(res.modelUsed, 'tts-1');
    assert.equal(res.voiceUsed, 'nova');
    assert.equal(res.mimeType, 'audio/wav');
    assert.ok(res.audioBuffer.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

