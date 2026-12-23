import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFriendlyGeminiError,
  extractStreamedAnalysisProgress,
  extractStreamedFeatureProgress,
  sanitizeApiKey,
  sanitizeDigestForAI,
  sanitizeFeaturePayload,
} from './serverHelpers.ts';

test('sanitizeApiKey trims whitespace, strips matching quotes, and rejects placeholders', () => {
  assert.equal(sanitizeApiKey('  "AIzaTest123"  '), 'AIzaTest123');
  assert.equal(sanitizeApiKey("'AIzaSingle456'"), 'AIzaSingle456');
  assert.equal(sanitizeApiKey('MY_GEMINI_API_KEY'), undefined);
  assert.equal(sanitizeApiKey('   '), undefined);
  assert.equal(sanitizeApiKey(undefined), undefined);
});

test('extractFriendlyGeminiError distinguishes missing key, location block, invalid key, and 503', () => {
  const missing = extractFriendlyGeminiError(new Error('403 Forbidden'), undefined);
  assert.equal(missing.status, 500);
  assert.match(missing.message, /تنظیم نشده/);

  const geo = extractFriendlyGeminiError(
    new Error('403 PERMISSION_DENIED: User location is not supported for the API use.'),
    'AIzaKey'
  );
  assert.equal(geo.status, 403);
  assert.match(geo.message, /VPN/);
  assert.match(geo.message, /location is not supported/);

  const invalid = extractFriendlyGeminiError(
    new Error('400 API_KEY_INVALID: API key not valid.'),
    'AIzaKey'
  );
  assert.equal(invalid.status, 403);
  assert.match(invalid.message, /معتبر نیست/);

  const busy = extractFriendlyGeminiError(
    new Error('503 gemini-4-hydrogen is currently experiencing high demand'),
    'AIzaKey'
  );
  assert.equal(busy.status, 503);
});

test('sanitizeDigestForAI strips node_modules entries from files, edges, paths, and reports', () => {
  const cleaned = sanitizeDigestForAI({
    projectName: 'demo',
    rankedFiles: [
      { file: 'src/app.ts', score: 50, symbols: [{ id: 'app_init', label: 'init', degree: 3 }] },
      {
        file: 'node_modules/react/index.js',
        score: 99,
        symbols: [{ id: 'nm_react', label: 'React', degree: 40 }],
      },
      {
        file: 'packages/web\\node_modules\\vite\\client.js',
        score: 10,
        symbols: [{ id: 'nm_vite', label: 'Vite', degree: 4 }],
      },
    ],
    keyEdges: [
      { from: 'app_init', to: 'src_db', label: 'calls' },
      { from: 'app_init', to: 'nm_react', label: 'imports' },
      { from: 'nm_vite', to: 'app_init', label: 'calls' },
    ],
    sampleIndexedPaths: [
      'src/app.ts',
      'src/node_modules_helper.ts',
      'node_modules/lodash/index.js',
      'apps/api/node_modules/zod/index.ts',
    ],
    godNodes: [
      { label: 'src/app.ts:init', edges: 10 },
      { label: 'node_modules/react/index.js', edges: 80 },
    ],
    surprisingConnections: [
      'src/app.ts -> src/db.ts',
      'node_modules/pkg/index.js -> src/app.ts',
    ],
    communities: [
      {
        cid: 0,
        title: 'Core',
        nodeCount: 2,
        sampleNodes: ['app.ts', 'node_modules/react/index.js'],
      },
    ],
  });

  assert.deepEqual(
    cleaned.rankedFiles.map((f) => f.file),
    ['src/app.ts']
  );
  assert.deepEqual(cleaned.keyEdges, [{ from: 'app_init', to: 'src_db', label: 'calls' }]);
  assert.deepEqual(cleaned.sampleIndexedPaths, ['src/app.ts', 'src/node_modules_helper.ts']);
  assert.deepEqual(cleaned.godNodes, [{ label: 'src/app.ts:init', edges: 10 }]);
  assert.deepEqual(cleaned.surprisingConnections, ['src/app.ts -> src/db.ts']);
  assert.deepEqual(cleaned.communities[0].sampleNodes, ['app.ts']);
});

test('sanitizeFeaturePayload strips node_modules nodes, edges, feature refs, and sourceFiles', () => {
  const cleaned = sanitizeFeaturePayload({
    feature: {
      id: 'auth',
      title: 'Auth',
      summary: 'Login flow',
      entryNodeId: 'n1',
      entryFile: 'src/auth.ts',
      involvedFiles: ['src/auth.ts', 'node_modules/jose/index.js'],
      involvedNodeIds: ['n1', 'nm1'],
    },
    subgraphNodes: [
      { id: 'n1', label: 'login', source_file: 'src/auth.ts', degree: 5 },
      { id: 'n2', label: 'verifyUser', source_file: 'src/db.ts', degree: 3 },
      { id: 'nm1', label: 'SignJWT', source_file: 'node_modules/jose/index.js', degree: 12 },
    ],
    subgraphEdges: [
      { from: 'n1', to: 'n2', label: 'calls' },
      { from: 'n1', to: 'nm1', label: 'imports' },
    ],
    sourceFiles: {
      'src/auth.ts': '1: export function login() {}',
      'node_modules/jose/index.js': '1: export class SignJWT {}',
      'packages\\api\\node_modules\\zod\\index.ts': '1: export const z = {}',
    },
  });

  assert.deepEqual(
    cleaned.subgraphNodes.map((n) => (n as { id: string }).id),
    ['n1', 'n2']
  );
  assert.deepEqual(cleaned.subgraphEdges, [{ from: 'n1', to: 'n2', label: 'calls' }]);
  assert.deepEqual(Object.keys(cleaned.sourceFiles), ['src/auth.ts']);
  assert.deepEqual((cleaned.feature as { involvedFiles: string[] }).involvedFiles, ['src/auth.ts']);
  assert.deepEqual((cleaned.feature as { involvedNodeIds: string[] }).involvedNodeIds, ['n1']);
});

test('extractStreamedAnalysisProgress tracks milestones and ignores overviewChapters titles', () => {
  const connectingEarly = extractStreamedAnalysisProgress('', 'connecting', 0, undefined, 0, 'در حال اتصال...');
  assert.equal(connectingEarly.phase, 'connecting');
  assert.equal(connectingEarly.percent, 6);
  assert.equal(connectingEarly.elapsedSeconds, 0);
  assert.equal(connectingEarly.statusHint, 'در حال اتصال...');

  const connectingWait = extractStreamedAnalysisProgress('', 'connecting', 0, undefined, 10);
  assert.equal(connectingWait.percent, 11);

  const thinkingSnap = extractStreamedAnalysisProgress('', 'thinking', 2, 'بررسی گراف', 4, undefined, 75);
  assert.equal(thinkingSnap.phase, 'thinking');
  assert.ok(
    thinkingSnap.percent > 14 && thinkingSnap.percent < 35,
    `Expected early thinking percent between 15 and 34, got ${thinkingSnap.percent}`
  );
  assert.equal(thinkingSnap.thoughtHint, 'بررسی گراف');
  assert.equal(thinkingSnap.hasTitle, false);
  assert.equal(thinkingSnap.hasStory, false);
  assert.equal(thinkingSnap.hasFeatures, false);
  assert.equal(thinkingSnap.streamedChars, 0);

  const sustainedThinking = extractStreamedAnalysisProgress('', 'thinking', 30, 'تحلیل عمیق‌تر', 45, undefined, 75);
  assert.ok(
    sustainedThinking.percent > 42 && sustainedThinking.percent <= 92,
    `Expected sustained thinking percent to climb past 42 and stay <= 92, got ${sustainedThinking.percent}`
  );

  const longThinking = extractStreamedAnalysisProgress('', 'thinking', 120, 'نهایی‌سازی', 240, undefined, 75);
  assert.ok(
    longThinking.percent > sustainedThinking.percent && longThinking.percent <= 92,
    `Expected long thinking percent > ${sustainedThinking.percent} and <= 92, got ${longThinking.percent}`
  );

  const highBudget = extractStreamedAnalysisProgress('', 'thinking', 0, undefined, 45, undefined, 130);
  const lowBudget = extractStreamedAnalysisProgress('', 'thinking', 0, undefined, 45, undefined, 40);
  assert.ok(
    lowBudget.percent > highBudget.percent,
    `Expected low reasoning budget (${lowBudget.percent}%) to pace ahead of high (${highBudget.percent}%) at 45s`
  );

  const partial = `{
    "projectTitle": "سامانه \\"هوشمند\\" آموزش",
    "appSummary": "توضیح کلی",
    "overviewStoryScript": "در این برنامه...",
    "overviewChapters": [
      { "title": "فصل اول غیرقابلیت", "summary": "خلاصه فصل" }
    ],
    "features": [
      { "id": "auth", "title": "ورود و احراز هویت", "summary": "..." },
      { "id": "quiz", "title": "آزمون آنلاین"`;

  const snap = extractStreamedAnalysisProgress(partial, 'generating', 2);
  assert.equal(snap.phase, 'generating');
  assert.equal(snap.projectTitle, 'سامانه "هوشمند" آموزش');
  assert.equal(snap.hasTitle, true);
  assert.equal(snap.hasSummary, true);
  assert.equal(snap.hasStory, true);
  assert.equal(snap.hasChapters, true);
  assert.equal(snap.hasFeatures, true);
  assert.equal(snap.discoveredFeaturesCount, 2);
  assert.deepEqual(snap.discoveredFeatureTitles, ['ورود و احراز هویت', 'آزمون آنلاین']);
  assert.ok(snap.percent >= 70 && snap.percent <= 97);
});

import {
  extractJsonObjectText,
  normalizeFeatureWalkthroughResult,
  normalizeProjectAnalysisResult,
  parseAnthropicSseDataLine,
  parseOpenAiSseDataLine,
  parseProviderModelsResponse,
  repairAndParseJsonObject,
  stripMarkdownJsonFences,
  validateAndNormalizeProviderBaseUrl,
} from './serverHelpers.ts';

test('validateAndNormalizeProviderBaseUrl normalizes valid HTTPS URLs and blocks unsafe addresses', () => {
  assert.equal(
    validateAndNormalizeProviderBaseUrl('https://api.openai.com', 'openai'),
    'https://api.openai.com/v1'
  );
  assert.equal(
    validateAndNormalizeProviderBaseUrl('https://openrouter.ai/api/v1/', 'openai'),
    'https://openrouter.ai/api/v1'
  );
  assert.equal(
    validateAndNormalizeProviderBaseUrl('https://api.anthropic.com/', 'anthropic'),
    'https://api.anthropic.com/v1'
  );
  assert.equal(
    validateAndNormalizeProviderBaseUrl('https://api.anthropic.com/v1/', 'anthropic'),
    'https://api.anthropic.com/v1'
  );

  assert.throws(
    () => validateAndNormalizeProviderBaseUrl('http://api.openai.com/v1', 'openai'),
    /https/
  );
  assert.throws(
    () => validateAndNormalizeProviderBaseUrl('https://localhost:8080/v1', 'openai'),
    /مجاز نیست/
  );
  assert.throws(
    () => validateAndNormalizeProviderBaseUrl('https://169.254.169.254/latest', 'openai'),
    /مجاز نیست/
  );
  assert.throws(
    () => validateAndNormalizeProviderBaseUrl('https://user:pass@api.openai.com/v1', 'openai'),
    /نام کاربری/
  );
});

test('parseProviderModelsResponse parses Gemini, OpenAI, and Anthropic model payloads cleanly', () => {
  const geminiModels = parseProviderModelsResponse('gemini', {
    models: [
      {
        name: 'models/embedding-001',
        supportedGenerationMethods: ['embedContent'],
      },
      {
        name: 'models/gemini-2.5-flash',
        displayName: 'Gemini 2.5 Flash',
        supportedGenerationMethods: ['generateContent'],
      },
    ],
  });
  assert.deepEqual(geminiModels, [
    { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash — Gemini 2.5 Flash' },
  ]);

  const openaiModels = parseProviderModelsResponse('openai', {
    data: [{ id: 'text-embedding-3-small' }, { id: 'gpt-4o' }],
  });
  assert.equal(openaiModels[0].id, 'gpt-4o');

  const anthropicModels = parseProviderModelsResponse('anthropic', {
    data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4' }],
  });
  assert.deepEqual(anthropicModels, [
    { id: 'claude-sonnet-4-20250514', label: 'claude-sonnet-4-20250514 — Claude Sonnet 4' },
  ]);
});

test('stripMarkdownJsonFences and extractJsonObjectText extract JSON even with prose around it', () => {
  assert.equal(stripMarkdownJsonFences('```json\n{"ok":true}\n```'), '{"ok":true}');
  assert.equal(stripMarkdownJsonFences('{"ok":true}'), '{"ok":true}');

  const withProse =
    'در ادامه تحلیل JSON آمده است:\n```json\n{"projectTitle": "دمو", "meta": {"braces": "{}"}}\n```\nامیدوارم مفید باشد.';
  assert.equal(
    extractJsonObjectText(withProse),
    '{"projectTitle": "دمو", "meta": {"braces": "{}"}}'
  );

  const rawProseWithoutFence = 'Here is the result: {"a": 1, "b": {"c": "x}"}} Thanks!';
  assert.equal(extractJsonObjectText(rawProseWithoutFence), '{"a": 1, "b": {"c": "x}"}}');
});

test('parseOpenAiSseDataLine parses deltas, reasoning, array content, [DONE], and inline errors', () => {
  assert.deepEqual(parseOpenAiSseDataLine('[DONE]'), { done: true });

  assert.deepEqual(
    parseOpenAiSseDataLine(
      JSON.stringify({
        choices: [{ delta: { reasoning_content: 'بررسی گراف', content: '{"a":' } }],
      })
    ),
    { thinkingDelta: 'بررسی گراف', textDelta: '{"a":' }
  );

  assert.deepEqual(
    parseOpenAiSseDataLine(
      JSON.stringify({
        choices: [{ delta: { content: [{ type: 'text', text: '1}' }] } }],
      })
    ),
    { textDelta: '1}' }
  );

  assert.deepEqual(
    parseOpenAiSseDataLine(JSON.stringify({ error: { message: 'Model overloaded' } })),
    { errorMessage: 'Model overloaded' }
  );
});

test('parseAnthropicSseDataLine parses text/thinking deltas, message_stop, and ALL SSE error events', () => {
  assert.deepEqual(parseAnthropicSseDataLine(JSON.stringify({ type: 'message_stop' })), {
    done: true,
  });

  assert.deepEqual(
    parseAnthropicSseDataLine(
      JSON.stringify({
        type: 'content_block_delta',
        delta: { type: 'thinking_delta', thinking: 'تحلیل فایل ورودی' },
      })
    ),
    { thinkingDelta: 'تحلیل فایل ورودی' }
  );

  assert.deepEqual(
    parseAnthropicSseDataLine(
      JSON.stringify({
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: '{"projectTitle":"Test"}' },
      })
    ),
    { textDelta: '{"projectTitle":"Test"}' }
  );

  // Critical regression test: errors without the word "Anthropic" must NEVER be swallowed
  assert.deepEqual(
    parseAnthropicSseDataLine(
      JSON.stringify({
        type: 'error',
        error: { type: 'overloaded_error', message: 'Overloaded' },
      })
    ),
    { errorMessage: 'Overloaded' }
  );
});

test('repairAndParseJsonObject strips think blocks, fixes unescaped newlines/trailing commas, and recovers truncated JSON', () => {
  const withThinkBlock = `<think>Let's inspect function foo() { return 1; }</think>\n{"projectTitle":"آزمایش","appSummary":"خلاصه\nدوم","features":[{"id":"f1","title":"ورود",}],}`;
  const parsedThink = repairAndParseJsonObject(withThinkBlock);
  assert.ok(parsedThink);
  assert.equal(parsedThink.projectTitle, 'آزمایش');
  assert.equal(parsedThink.appSummary, 'خلاصه\nدوم');

  // Truncated mid-way through second feature (simulates finish_reason=length)
  const truncated = `{"projectTitle":"سامانه","appSummary":"خلاصه برنامه","overviewStoryScript":"داستان کامل برنامه","overviewChapters":[{"title":"فصل ۱","summary":"شروع"}],"features":[{"id":"auth","title":"ورود","summary":"احراز هویت","category":"امنیت","entryNodeId":"n1","entryFile":"auth.ts","involvedNodeIds":["n1"],"involvedFiles":["auth.ts"],"outcomeSummary":"ورود موفق"},{"id":"pay","title":"پرداخت ناقص`;
  const recovered = repairAndParseJsonObject(truncated);
  assert.ok(recovered);
  const normalized = normalizeProjectAnalysisResult(recovered, 'demo');
  assert.ok(normalized);
  assert.equal(normalized.projectTitle, 'سامانه');
  assert.ok(Array.isArray(normalized.features));
  assert.ok((normalized.features as unknown[]).length >= 1);

  // Echoed JSON schema object must be rejected (null)
  const echoedSchema = JSON.stringify({
    type: 'object',
    properties: { projectTitle: { type: 'string' } },
    required: ['projectTitle'],
  });
  assert.equal(repairAndParseJsonObject(echoedSchema), null);
});

test('parseOpenAiSseDataLine captures finish_reason, refusal, and Responses API SSE events', () => {
  assert.deepEqual(
    parseOpenAiSseDataLine(
      JSON.stringify({
        choices: [{ delta: { content: '' }, finish_reason: 'length' }],
      })
    ),
    { finishReason: 'length' }
  );

  assert.deepEqual(
    parseOpenAiSseDataLine(
      JSON.stringify({
        choices: [{ delta: { refusal: 'Cannot process request' } }],
      })
    ),
    { refusalMessage: 'Cannot process request' }
  );

  assert.deepEqual(
    parseOpenAiSseDataLine(
      JSON.stringify({
        type: 'response.output_text.delta',
        delta: '{"projectTitle":"OK"}',
      })
    ),
    { textDelta: '{"projectTitle":"OK"}' }
  );

  assert.deepEqual(
    parseOpenAiSseDataLine(
      JSON.stringify({
        type: 'response.output_text.done',
        text: '{"projectTitle":"Done"}',
      })
    ),
    { textDelta: '{"projectTitle":"Done"}' }
  );

  assert.deepEqual(
    parseOpenAiSseDataLine(
      JSON.stringify({
        choices: [{ delta: { tool_calls: [{ function: { arguments: '{"a":1}' } }] } }],
      })
    ),
    { textDelta: '{"a":1}' }
  );
});

test('normalizeFeatureWalkthroughResult sorts steps into entry -> execution -> completion order and sorts lineExplanations', () => {
  const normalized = normalizeFeatureWalkthroughResult(
    {
      featureId: 'login',
      featureTitle: 'ورود کاربر',
      steps: [
        {
          stepIndex: 3,
          phase: 'completion',
          title: 'بازگشت پاسخ',
          nodeId: 'n3',
          lineExplanations: [
            { lineNumber: 22, codeLine: 'return res.json(ok)', explanation: 'پاسخ نهایی را می‌فرستد.' },
            { lineNumber: 20, codeLine: 'const ok = true;', explanation: 'نتیجه موفق را می‌سازد.' },
          ],
        },
        {
          stepIndex: 2,
          phase: 'execution',
          title: 'اعتبارسنجی رمز',
          nodeId: 'invalid-hallucinated-id',
          lineExplanations: [],
        },
        {
          stepIndex: 1,
          phase: 'entry',
          title: 'دریافت درخواست',
          nodeId: 'n1',
          lineExplanations: [],
        },
      ],
    },
    [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }]
  );

  const steps = normalized.steps as Array<{
    stepIndex: number;
    phase: string;
    nodeId: string;
    fromNodeId?: string;
    lineExplanations: Array<{ lineNumber: number }>;
  }>;

  assert.equal(steps.length, 3);
  assert.deepEqual(
    steps.map((s) => [s.stepIndex, s.phase]),
    [
      [1, 'entry'],
      [2, 'execution'],
      [3, 'completion'],
    ]
  );
  assert.equal(steps[1].nodeId, 'n1'); // hallucinated id safely falls back to valid subgraph node
  assert.equal(steps[2].fromNodeId, 'n1'); // continuous fromNodeId chain
  assert.deepEqual(
    steps[2].lineExplanations.map((l) => l.lineNumber),
    [20, 22]
  );
});

test('normalizeFeatureWalkthroughResult preserves branching fromNodeId and whitelists edgeKind, layerKind, and ioHint', () => {
  const normalized = normalizeFeatureWalkthroughResult(
    {
      featureId: 'checkout',
      featureTitle: 'ثبت سفارش',
      steps: [
        {
          stepIndex: 1,
          phase: 'entry',
          title: 'دریافت سفارش',
          nodeId: 'n1',
          layerKind: 'api',
          ioHint: 'درخواست ← داده سفارش',
        },
        {
          stepIndex: 2,
          phase: 'execution',
          title: 'بررسی موجودی',
          nodeId: 'n2',
          fromNodeId: 'n1',
          edgeKind: 'branch',
          layerKind: 'validation',
          edgeLabel: 'در صورت موجود بودن',
        },
        {
          stepIndex: 3,
          phase: 'execution',
          title: 'مسیر خطا',
          nodeId: 'n3',
          fromNodeId: 'n1', // genuine fork back to n1
          edgeKind: 'error',
          layerKind: 'bogus_layer',
          edgeLabel: 'در صورت نبود موجودی',
          ioHint: 'خطا ← پاسخ ۴۰۹',
        },
        {
          stepIndex: 4,
          phase: 'completion',
          title: 'پاسخ نهایی',
          nodeId: 'n4',
          fromNodeId: 'n4', // self-loop must fall back to previous step n3
          edgeKind: 'invalid_kind',
        },
      ],
    },
    [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }, { id: 'n4' }]
  );

  const steps = normalized.steps as Array<{
    nodeId: string;
    fromNodeId?: string;
    edgeKind?: string;
    layerKind?: string;
    ioHint?: string;
  }>;

  assert.equal(steps[0].layerKind, 'api');
  assert.equal(steps[0].ioHint, 'درخواست ← داده سفارش');
  assert.equal(steps[1].fromNodeId, 'n1');
  assert.equal(steps[1].edgeKind, 'branch');
  assert.equal(steps[2].fromNodeId, 'n1'); // preserved real fork!
  assert.equal(steps[2].edgeKind, 'error');
  assert.equal(steps[2].layerKind, undefined); // invalid layer stripped
  assert.equal(steps[3].fromNodeId, 'n3'); // self-loop prevented
  assert.equal(steps[3].edgeKind, undefined); // invalid edgeKind stripped
});

test('normalizeFeatureWalkthroughResult preserves Phase 3 pedagogical fields, deduplicates glossary, and filters invalid roles', () => {
  const normalized = normalizeFeatureWalkthroughResult(
    {
      featureId: 'payment',
      featureTitle: 'پرداخت سفارش',
      featureGoal: 'کاربر بتواند مبلغ سبد خرید را به‌صورت امن پرداخت کند.',
      analogy: 'مثل صندوق‌دار فروشگاه که قبل از چاپ رسید، موجودی کارت را چک می‌کند.',
      steps: [
        {
          stepIndex: 1,
          phase: 'entry',
          title: 'اعتبارسنجی مبلغ سفارش',
          nodeId: 'n1',
          whyItExists: 'تا از ارسال مبلغ منفی یا دستکاری‌شده از مرورگر جلوگیری شود.',
          ifRemovedOrFails: 'کاربر می‌تواند با مبلغ صفر سفارش ثبت کند.',
          concreteExample: 'سبد خرید ۲ کالا ← جمع ۵۰۰ هزار تومان ← تأیید مبلغ',
          glossary: [
            { term: 'Validation', meaning: 'بررسی درست بودن ورودی پیش از اجرای منطق اصلی.' },
            { term: 'validation', meaning: 'تکراری که باید حذف شود.' },
            { term: '   ', meaning: 'خالی و نامعتبر' },
          ],
          lineExplanations: [
            {
              lineNumber: 10,
              codeLine: 'if (amount <= 0) throw new Error();',
              explanation: 'مبلغ صفر یا منفی را متوقف می‌کند.',
              why: 'برای جلوگیری از ثبت تراکنش نامعتبر و خسارت مالی.',
              role: 'guard',
            },
            {
              lineNumber: 11,
              codeLine: 'const total = calc(items);',
              explanation: 'جمع واقعی اقلام را از دیتابیس حساب می‌کند.',
              role: 'invalid_role',
            },
          ],
        },
      ],
    },
    [{ id: 'n1' }]
  );

  assert.equal(normalized.featureGoal, 'کاربر بتواند مبلغ سبد خرید را به‌صورت امن پرداخت کند.');
  assert.equal(normalized.analogy, 'مثل صندوق‌دار فروشگاه که قبل از چاپ رسید، موجودی کارت را چک می‌کند.');

  const steps = normalized.steps as Array<{
    whyItExists?: string;
    ifRemovedOrFails?: string;
    concreteExample?: string;
    glossary?: Array<{ term: string; meaning: string }>;
    lineExplanations: Array<{ lineNumber: number; why?: string; role?: string }>;
  }>;

  assert.equal(steps[0].whyItExists, 'تا از ارسال مبلغ منفی یا دستکاری‌شده از مرورگر جلوگیری شود.');
  assert.equal(steps[0].ifRemovedOrFails, 'کاربر می‌تواند با مبلغ صفر سفارش ثبت کند.');
  assert.equal(steps[0].concreteExample, 'سبد خرید ۲ کالا ← جمع ۵۰۰ هزار تومان ← تأیید مبلغ');
  assert.equal(steps[0].glossary?.length, 1);
  assert.equal(steps[0].glossary?.[0].term, 'Validation');
  assert.equal(steps[0].lineExplanations[0].role, 'guard');
  assert.equal(steps[0].lineExplanations[0].why, 'برای جلوگیری از ثبت تراکنش نامعتبر و خسارت مالی.');
  assert.equal(steps[0].lineExplanations[1].role, undefined);
});

test('extractStreamedFeatureProgress tracks provider, speed, thinkingCount, percent, and discovered step titles', () => {
  const connecting = extractStreamedFeatureProgress({
    partialJson: '',
    phase: 'connecting',
    elapsedSeconds: 4,
    providerLabel: 'OpenAI',
    model: 'gpt-5',
    statusHint: 'در حال اتصال...',
  });
  assert.equal(connecting.phase, 'connecting');
  assert.equal(connecting.providerLabel, 'OpenAI');
  assert.equal(connecting.model, 'gpt-5');
  assert.equal(connecting.receiveSpeedBps, 0);
  assert.ok(connecting.percent >= 5 && connecting.percent <= 14);

  const thinking = extractStreamedFeatureProgress({
    partialJson: '',
    phase: 'thinking',
    thinkingCount: 5,
    thoughtHint: 'ردیابی مسیر ورود درس',
    elapsedSeconds: 12,
    providerLabel: 'OpenAI',
    model: 'gpt-5',
    expectedDurationSeconds: 55,
  });
  assert.equal(thinking.phase, 'thinking');
  assert.equal(thinking.thinkingCount, 5);
  assert.equal(thinking.thoughtHint, 'ردیابی مسیر ورود درس');
  assert.ok(thinking.percent > 15 && thinking.percent < 55);
  assert.equal(thinking.hasSteps, false);
  assert.equal(thinking.hasSummary, false);

  const sustainedFeatureThinking = extractStreamedFeatureProgress({
    partialJson: '',
    phase: 'thinking',
    thinkingCount: 35,
    elapsedSeconds: 45,
    providerLabel: 'Gemini',
    model: 'gemini-4-helium',
    expectedDurationSeconds: 55,
  });
  assert.ok(
    sustainedFeatureThinking.percent > 40 && sustainedFeatureThinking.percent <= 92,
    `Expected sustained feature thinking percent > 40 and <= 92, got ${sustainedFeatureThinking.percent}`
  );

  const partial = `{
    "featureId": "lesson-progress",
    "featureTitle": "یادگیری درس‌ها و پیگیری پیشرفت",
    "entryPointSummary": "درخواست ثبت پیشرفت ارسال می‌شود",
    "fullAudioScript": "در این قابلیت کاربر...",
    "steps": [
      { "stepIndex": 1, "title": "دریافت درخواست درس در کنترلر", "nodeId": "n1" },
      { "stepIndex": 2, "title": "بررسی دسترسی و ذخیره پیشرفت"`;

  const generating = extractStreamedFeatureProgress({
    partialJson: partial,
    phase: 'generating',
    thinkingCount: 5,
    elapsedSeconds: 18,
    receiveSpeedBps: 1450.6,
    providerLabel: 'OpenAI',
    model: 'gpt-5',
  });
  assert.equal(generating.hasSummary, true);
  assert.equal(generating.hasAudioScript, true);
  assert.equal(generating.hasSteps, true);
  assert.equal(generating.discoveredStepsCount, 2);
  assert.deepEqual(generating.discoveredStepTitles, [
    'دریافت درخواست درس در کنترلر',
    'بررسی دسترسی و ذخیره پیشرفت',
  ]);
  assert.equal(generating.receiveSpeedBps, 1451);
  assert.equal(generating.streamedChars, partial.length);
  assert.ok(generating.percent >= 60 && generating.percent <= 97);
});

import { mergeWavBuffers } from './speechHelpers.ts';

test('validateAndNormalizeProviderBaseUrl strips accidentally pasted OpenAI endpoint suffixes', () => {
  assert.equal(
    validateAndNormalizeProviderBaseUrl('https://api.openai.com/v1/chat/completions', 'openai'),
    'https://api.openai.com/v1'
  );
  assert.equal(
    validateAndNormalizeProviderBaseUrl('https://openrouter.ai/api/v1/responses/', 'openai'),
    'https://openrouter.ai/api/v1'
  );
  assert.equal(
    validateAndNormalizeProviderBaseUrl('https://api.openai.com/v1/audio/speech', 'openai'),
    'https://api.openai.com/v1'
  );
});

test('parseProviderModelsResponse filters non-chat OpenAI models like embeddings, TTS, whisper, and realtime', () => {
  const openaiModels = parseProviderModelsResponse('openai', {
    data: [
      { id: 'text-embedding-3-small' },
      { id: 'gpt-4o-mini-tts' },
      { id: 'tts-1' },
      { id: 'whisper-1' },
      { id: 'gpt-4o-realtime-preview' },
      { id: 'gpt-image-1' },
      { id: 'omni-moderation-latest' },
      { id: 'gpt-5' },
      { id: 'gpt-4o' },
      { id: 'o3-mini' },
    ],
  });
  assert.deepEqual(
    openaiModels.map((m) => m.id),
    ['gpt-4o', 'gpt-5', 'o3-mini']
  );
});

test('normalizeFeatureWalkthroughResult coerces numeric strings for line numbers and stepIndex', () => {
  const normalized = normalizeFeatureWalkthroughResult(
    {
      featureId: 'f1',
      featureTitle: 'تست عددی',
      steps: [
        {
          stepIndex: '2',
          phase: 'execution',
          title: 'گام ۲',
          nodeId: 'n1',
          startLine: '10',
          endLine: '15',
          lineExplanations: [{ lineNumber: '12', codeLine: 'const x = 1;', explanation: 'توضیح خط' }],
        },
      ],
    },
    [{ id: 'n1' }]
  );
  const step = (normalized.steps as Array<{ startLine: number; endLine: number; lineExplanations: Array<{ lineNumber: number }> }>)[0];
  assert.equal(step.startLine, 10);
  assert.equal(step.endLine, 15);
  assert.equal(step.lineExplanations[0].lineNumber, 12);
});

test('mergeWavBuffers locates data chunk past extra LIST subchunk and handles 0xFFFFFFFF streaming length', () => {
  const makeWav = (pcm: Buffer, withListChunk: boolean, sentinelSize: boolean) => {
    const fmt = Buffer.alloc(24);
    fmt.write('fmt ', 0, 'ascii');
    fmt.writeUInt32LE(16, 4);
    fmt.writeUInt16LE(1, 8);
    fmt.writeUInt16LE(1, 10);
    fmt.writeUInt32LE(24000, 12);
    fmt.writeUInt32LE(48000, 16);
    fmt.writeUInt16LE(2, 20);
    fmt.writeUInt16LE(16, 22);

    const list = withListChunk ? Buffer.from('LIST\x04\x00\x00\x00INFO', 'binary') : Buffer.alloc(0);
    const dataHeader = Buffer.alloc(8);
    dataHeader.write('data', 0, 'ascii');
    dataHeader.writeUInt32LE(sentinelSize ? 0xffffffff : pcm.length, 4);

    const payload = Buffer.concat([Buffer.from('WAVE', 'ascii'), fmt, list, dataHeader, pcm]);
    const riff = Buffer.alloc(8);
    riff.write('RIFF', 0, 'ascii');
    riff.writeUInt32LE(payload.length, 4);
    return Buffer.concat([riff, payload]);
  };

  const wav1 = makeWav(Buffer.from([1, 2, 3, 4]), true, true);
  const wav2 = makeWav(Buffer.from([5, 6, 7, 8]), false, false);
  const merged = mergeWavBuffers([wav1, wav2]);
  assert.equal(merged.length, 44 + 8);
  assert.equal(merged.readUInt32LE(40), 8);
  assert.deepEqual([...merged.subarray(44)], [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('normalizeFeatureWalkthroughResult preserves detailed inputs, mechanics, challenge, outputs, and long Persian explanations', () => {
  const longInputs = 'پارامتر project و serviceName '.repeat(25).trim();
  const longWhatItDoes = 'ابتدا وابستگی‌ها مرتب و اعتبارسنجی می‌شوند '.repeat(25).trim();
  const longChallenge = 'جلوگیری از ساخت هم‌زمان دو کانتینر هم‌نام '.repeat(20).trim();
  const longOutputs = 'شناسه کانتینر و وضعیت نهایی بازگردانده می‌شود '.repeat(20).trim();
  const longWhy = 'برای حفظ یکپارچگی وضعیت سیستم و جلوگیری از تداخل منابع '.repeat(15).trim();
  const normalized = normalizeFeatureWalkthroughResult(
    {
      featureId: 'compose-create',
      featureTitle: 'ایجاد سرویس',
      featureGoal: 'هدف قابلیت '.repeat(60).trim(),
      steps: [
        {
          stepIndex: 1,
          phase: 'entry',
          title: 'آماده‌سازی ساخت کانتینر',
          nodeId: 'n1',
          ioHint: 'project + options ← container IDs',
          inputsDetail: longInputs,
          whatItDoes: longWhatItDoes,
          challengeSolved: longChallenge,
          outputsDetail: longOutputs,
          whyItExists: longWhy,
          ifRemovedOrFails: longWhy,
          concreteExample: longInputs,
          startLine: 1,
          endLine: 10,
          codeSnippet: 'func create() {\n}',
          lineExplanations: [
            { lineNumber: 1, codeLine: 'func create() {', explanation: 'شروع ساخت', why: longWhy, role: 'call' },
          ],
          narration: longWhatItDoes,
        },
      ],
    },
    [{ id: 'n1' }]
  );
  const step = (normalized.steps as Array<Record<string, unknown>>)[0];
  assert.equal(step.inputsDetail, longInputs);
  assert.equal(step.whatItDoes, longWhatItDoes);
  assert.equal(step.challengeSolved, longChallenge);
  assert.equal(step.outputsDetail, longOutputs);
  assert.equal(step.whyItExists, longWhy);
  assert.equal((step.lineExplanations as Array<Record<string, unknown>>)[0].why, longWhy);
  assert.ok(String(normalized.featureGoal).length > 500);
});




