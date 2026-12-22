import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyEntryKind,
  deduplicateAndValidateFeatures,
  discoverFeatureSeeds,
  extractDomainKey,
  isMeaningfulStructuralJson,
  mergeDiscoveredFeatures,
} from './featureDiscovery';
import type { ParsedGraph } from '../types/graphify';

test('classifyEntryKind detects multi-language entrypoints without false positives', () => {
  assert.equal(classifyEntryKind('backend/app/views.py'), 'ui');
  assert.equal(classifyEntryKind('backend/app/urls.py'), 'route');
  assert.equal(classifyEntryKind('src/webhooks/stripe.ts'), 'webhook');
  assert.equal(classifyEntryKind('src/jobs/emailCleanup.ts'), 'job');
  assert.equal(classifyEntryKind('cmd/server/main.go'), 'command');
  assert.equal(classifyEntryKind('src/graphql/resolvers/order.ts'), 'resolver');
  assert.equal(classifyEntryKind('app/Http/Controllers/UserController.php'), 'controller');
  assert.equal(classifyEntryKind('src/api/endpoints/health.ts'), 'api');
  assert.equal(classifyEntryKind('src/use-cases/checkout.ts'), 'service');
  assert.equal(classifyEntryKind('docs/openapi.json'), 'config');
  // Must NOT false-match pagination or non-entrypoint helpers
  assert.equal(classifyEntryKind('src/utils/pagination.ts'), null);
  assert.equal(classifyEntryKind('src/lib/formatter.ts'), null);
});

test('isMeaningfulStructuralJson keeps API/route manifests and rejects tooling/locale/data JSON', () => {
  assert.equal(isMeaningfulStructuralJson('api/openapi.json'), true);
  assert.equal(isMeaningfulStructuralJson('config/routes.json'), true);
  assert.equal(isMeaningfulStructuralJson('public/manifest.json'), true);
  assert.equal(isMeaningfulStructuralJson('package.json'), false);
  assert.equal(isMeaningfulStructuralJson('tsconfig.app.json'), false);
  assert.equal(isMeaningfulStructuralJson('src/locales/fa.json'), false);
  assert.equal(isMeaningfulStructuralJson('src/fixtures/users.json'), false);
  assert.equal(isMeaningfulStructuralJson('node_modules/pkg/routes.json'), false);
});

test('extractDomainKey preserves meaningful monorepo and feature module domains', () => {
  assert.equal(extractDomainKey('src/features/billing/service.ts'), 'features/billing');
  assert.equal(extractDomainKey('apps/api/routes/users.ts'), 'apps/api/routes');
  assert.equal(extractDomainKey('src/notifications/cron.ts'), 'notifications');
  assert.equal(extractDomainKey('index.ts'), 'root');
});

test('discoverFeatureSeeds guarantees domain diversity even with dominant god-file module', () => {
  const nodes = [
    // 10 high-degree core files trying to monopolize seeds
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `core_${i}`,
      label: `coreHandler${i}`,
      community: 0,
      source_file: `src/core/service_${i}.ts`,
      degree: 100 - i,
    })),
    // Peripheral low-degree domains that must still be discovered
    { id: 'bill_1', label: 'stripeWebhook', community: 1, source_file: 'src/billing/webhooks/stripe.ts', degree: 4 },
    { id: 'cron_1', label: 'nightlyReport', community: 2, source_file: 'src/reports/cron/nightly.ts', degree: 3 },
    { id: 'admin_1', label: 'exportUsers', community: 3, source_file: 'src/admin/controllers/export.ts', degree: 3 },
  ];
  const graph: ParsedGraph = {
    nodes,
    edges: [{ from: 'bill_1', to: 'core_0', label: 'calls' }],
    legend: [],
    report: {
      projectName: 'diverse-app',
      date: '2026-12-21',
      summaryLines: [],
      godNodes: [],
      communities: [
        { cid: 0, title: 'Core', nodeCount: 10, sampleNodes: [] },
        { cid: 1, title: 'Billing', nodeCount: 1, sampleNodes: [] },
        { cid: 2, title: 'Reports', nodeCount: 1, sampleNodes: [] },
        { cid: 3, title: 'Admin', nodeCount: 1, sampleNodes: [] },
      ],
      surprisingConnections: [],
      rawMarkdown: '',
    },
  };

  const seeds = discoverFeatureSeeds(graph, ['config/openapi.json'], { maxSeeds: 6 });
  const seedFiles = seeds.map((s) => s.entryFile);
  assert.ok(seedFiles.includes('src/billing/webhooks/stripe.ts'), 'Billing webhook must survive');
  assert.ok(seedFiles.includes('src/reports/cron/nightly.ts'), 'Reports cron must survive');
  assert.ok(seedFiles.includes('src/admin/controllers/export.ts'), 'Admin export must survive');
});

test('deduplicateAndValidateFeatures merges semantic/structural duplicates and repairs files', () => {
  const validNodeIds = new Set(['n1', 'n2', 'n3']);
  const nodeIdToFile = new Map([
    ['n1', 'src/auth/login.ts'],
    ['n2', 'src/auth/token.ts'],
    ['n3', 'src/billing/pay.ts'],
  ]);
  const validFiles = new Set(['src/auth/login.ts', 'src/auth/token.ts', 'src/billing/pay.ts']);

  const deduped = deduplicateAndValidateFeatures(
    [
      {
        id: 'auth-1',
        title: 'ورود کاربر به سامانه',
        summary: 'کوتاه',
        category: 'احراز هویت',
        entryNodeId: 'n1',
        entryFile: '',
        involvedNodeIds: ['n1', 'hallucinated_node'],
        involvedFiles: ['src/auth/login.ts'],
        outcomeSummary: 'ورود موفق',
      },
      {
        id: 'auth-dup-by-entry',
        title: 'احراز هویت و ورود',
        summary: 'توضیح بسیار کامل‌تر درباره بررسی رمز عبور و ساخت توکن نشست',
        category: 'امنیت',
        entryNodeId: 'n1',
        entryFile: 'src/auth/login.ts',
        involvedNodeIds: ['n1', 'n2'],
        involvedFiles: ['src/auth/login.ts', 'src/auth/token.ts'],
        outcomeSummary: 'صدور توکن معتبر',
      },
      {
        id: 'pay-1',
        title: 'پرداخت آنلاین',
        summary: 'ثبت سفارش و پرداخت',
        category: 'مالی',
        entryNodeId: 'n3',
        entryFile: 'src/billing/pay.ts',
        involvedNodeIds: ['n3'],
        involvedFiles: ['src/billing/pay.ts', 'ghost/missing.ts'],
        outcomeSummary: 'تایید تراکنش',
      },
    ],
    { validNodeIds, nodeIdToFile, validFiles }
  );

  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].entryFile, 'src/auth/login.ts'); // recovered from nodeIdToFile
  assert.deepEqual(deduped[0].involvedNodeIds, ['n1', 'n2']); // hallucinated dropped, union kept
  assert.match(deduped[0].summary, /توضیح بسیار کامل‌تر/);
  assert.deepEqual(deduped[1].involvedFiles, ['src/billing/pay.ts']); // missing ghost stripped
});

test('mergeDiscoveredFeatures skips duplicates and guarantees unique IDs', () => {
  const existing = [
    {
      id: 'feat-1',
      title: 'مدیریت کاربران',
      summary: 'ایجاد و ویرایش',
      category: 'کاربران',
      entryNodeId: 'u1',
      entryFile: 'src/users/controller.ts',
      involvedNodeIds: ['u1'],
      involvedFiles: ['src/users/controller.ts'],
      outcomeSummary: 'ذخیره شد',
    },
  ];
  const { merged, addedCount } = mergeDiscoveredFeatures(existing, [
    {
      id: 'dup-zwnj',
      title: 'مدیریت‌کاربران', // ZWNJ variation of same title
      summary: 'تکراری',
      category: 'کاربران',
      entryNodeId: 'u9',
      entryFile: 'src/users/other.ts',
      involvedNodeIds: ['u9'],
      involvedFiles: ['src/users/other.ts'],
      outcomeSummary: '',
    },
    {
      id: 'feat-1', // colliding ID but genuinely new feature
      title: 'ارسال اعلان ایمیلی',
      summary: 'اعلان رویدادها',
      category: 'اعلان‌ها',
      entryNodeId: 'm1',
      entryFile: 'src/notifications/mailer.ts',
      involvedNodeIds: ['m1'],
      involvedFiles: ['src/notifications/mailer.ts'],
      outcomeSummary: 'ایمیل ارسال شد',
    },
  ]);

  assert.equal(addedCount, 1);
  assert.equal(merged.length, 2);
  assert.notEqual(merged[0].id, merged[1].id);
});
