import test from 'node:test';
import assert from 'node:assert/strict';
import type { FeatureWalkthrough } from '../types/graphify';
import {
  assessWalkthroughPedagogy,
  getLineRoleLabel,
  isShallowSymbolEcho,
} from './explanationQuality';

test('getLineRoleLabel maps all supported roles to Persian labels and handles missing role', () => {
  assert.equal(getLineRoleLabel('guard'), 'شرط نگهبان');
  assert.equal(getLineRoleLabel('validation'), 'اعتبارسنجی');
  assert.equal(getLineRoleLabel('transform'), 'تبدیل داده');
  assert.equal(getLineRoleLabel('io'), 'ورودی / خروجی');
  assert.equal(getLineRoleLabel('error'), 'مدیریت خطا');
  assert.equal(getLineRoleLabel(undefined), '');
});

test('isShallowSymbolEcho detects overly short or name-echoing descriptions', () => {
  assert.equal(isShallowSymbolEcho('فراخوانی تابع', 'verifyToken'), true);
  assert.equal(isShallowSymbolEcho('تابع verifyToken اجرا می‌شود', 'verifyToken'), true);
  assert.equal(
    isShallowSymbolEcho(
      'این خط امضای توکن کاربر را بررسی می‌کند تا مطمئن شود درخواست از کاربر معتبر آمده و دستکاری نشده است.',
      'verifyToken'
    ),
    false
  );
});

test('assessWalkthroughPedagogy distinguishes legacy shallow walkthroughs from rich Phase 3 guides', () => {
  const shallow: FeatureWalkthrough = {
    featureId: 'f1',
    featureTitle: 'ورود',
    entryPointSummary: 'شروع',
    completionSummary: 'پایان',
    fullAudioScript: 'داستان',
    subgraphNodes: [],
    subgraphEdges: [],
    steps: [
      {
        stepIndex: 1,
        phase: 'entry',
        title: 'دریافت فرم',
        nodeId: 'n1',
        filePath: 'src/auth.ts',
        symbolName: 'login',
        startLine: 1,
        endLine: 4,
        codeSnippet: 'const a = 1;',
        lineExplanations: [{ lineNumber: 1, codeLine: 'const a = 1;', explanation: 'مقدار را می‌گیرد.' }],
        narration: 'توضیح کوتاه',
      },
    ],
  };

  const shallowReport = assessWalkthroughPedagogy(shallow);
  assert.equal(shallowReport.needsDeeperRefresh, true);
  assert.equal(shallowReport.hasFeatureGoal, false);

  const deep: FeatureWalkthrough = {
    ...shallow,
    featureGoal: 'اجازه می‌دهد کاربر با امنیت وارد حساب خود شود و به داده‌های شخصی دسترسی پیدا کند.',
    analogy: 'مثل نگهبان ساختمان است که کارت شناسایی را قبل از ورود بررسی می‌کند.',
    steps: [
      {
        ...shallow.steps[0],
        inputsDetail: 'ایمیل و رمز عبور خام کاربر را از بدنه درخواست HTTP دریافت می‌کند.',
        whatItDoes: 'ابتدا فرمت ایمیل را بررسی می‌کند، کاربر را در پایگاه داده می‌جوید و سپس هش رمز را با bcrypt مقایسه می‌کند.',
        challengeSolved: 'از ورود غیرمجاز و حملات timing attack هنگام مقایسه مستقیم رشته‌های رمز جلوگیری می‌کند.',
        outputsDetail: 'در صورت موفقیت یک توکن JWT امضاشده برمی‌گرداند و در غیر این صورت خطای 401 می‌فرستد.',
        whyItExists: 'برای اطمینان از اینکه درخواست واقعاً از سمت صاحب حساب ارسال شده است.',
        ifRemovedOrFails: 'هر کسی بدون رمز می‌تواند به اطلاعات حساس کاربران دسترسی بگیرد.',
        concreteExample: '{ email: "ali@example.com" } ← بررسی رمز ← صدور توکن ورود',
        narration: 'این گام ورودی کاربر یعنی ایمیل و رمز عبور را از درخواست ورود دریافت می‌کند و پیش از هر دسترسی دیگر، هویت کاربر را به‌صورت امن می‌سنجد.',
        lineExplanations: [
          {
            lineNumber: 1,
            codeLine: 'const ok = verify(pw);',
            explanation: 'رمز واردشده را با نسخه هش‌شده مقایسه می‌کند.',
            why: 'چون رمز واقعی هرگز نباید به‌صورت متن ساده ذخیره یا مقایسه شود.',
            role: 'validation',
          },
        ],
      },
    ],
  };

  const deepReport = assessWalkthroughPedagogy(deep);
  assert.equal(deepReport.needsDeeperRefresh, false);
  assert.equal(deepReport.hasFeatureGoal, true);
  assert.equal(deepReport.hasAnalogy, true);
  assert.equal(deepReport.stepsWithWhy, 1);
  assert.equal(deepReport.stepsWithInputs, 1);
  assert.equal(deepReport.stepsWithOutputs, 1);
  assert.equal(deepReport.stepsWithChallenge, 1);
  assert.equal(deepReport.stepsWithFailureImpact, 1);
  assert.equal(deepReport.stepsWithExample, 1);
  assert.equal(deepReport.linesWithWhy, 1);
  assert.ok(deepReport.avgNarrationLength > 100);
});
