import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_AI_PROGRESS,
  INITIAL_FEATURE_PROGRESS,
  calculateTransferSpeedBps,
  computeEtaSeconds,
  computeReadingProgress,
  computeUploadingProgress,
  formatBytes,
  formatEta,
  formatTransferSpeed,
  getAiAnalysisStageLabel,
  getFeatureAnalysisStageLabel,
} from './uploadProgress';

test('calculateTransferSpeedBps calculates bytes per second safely', () => {
  assert.equal(calculateTransferSpeedBps(0, 500), 0);
  assert.equal(calculateTransferSpeedBps(1024 * 100, 1000), 102400);
  assert.equal(calculateTransferSpeedBps(5000, 0), 500000);
});

test('computeUploadingProgress calculates 30-100% upload progress and remaining bytes', () => {
  const half = computeUploadingProgress(500, 1000);
  assert.equal(half.uploadPercent, 50);
  assert.equal(half.remainingBytes, 500);
  assert.equal(half.overallPercent, 65);

  const done = computeUploadingProgress(1000, 1000);
  assert.equal(done.uploadPercent, 100);
  assert.equal(done.remainingBytes, 0);
  assert.equal(done.overallPercent, 100);
});

test('computeReadingProgress and getAiAnalysisStageLabel reflect stage milestones', () => {
  assert.equal(computeReadingProgress(0, 100), 4);
  assert.equal(computeReadingProgress(100, 100), 30);

  assert.match(getAiAnalysisStageLabel(INITIAL_AI_PROGRESS), /اتصال/);
  assert.match(
    getAiAnalysisStageLabel({ ...INITIAL_AI_PROGRESS, phase: 'thinking' }),
    /تحلیل معماری/
  );
  assert.match(
    getAiAnalysisStageLabel({
      ...INITIAL_AI_PROGRESS,
      phase: 'generating',
      hasFeatures: true,
      discoveredFeaturesCount: 4,
    }),
    /4 قابلیت/
  );
});

test('formatBytes, formatTransferSpeed, and formatEta format human-readable strings', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');

  assert.equal(formatTransferSpeed(0), 'در حال سنجش...');
  assert.equal(formatTransferSpeed(2048), '2.0 KB/s');
  assert.equal(formatTransferSpeed(3 * 1024 * 1024), '3.00 MB/s');

  assert.equal(computeEtaSeconds(0, 1000), 0);
  assert.equal(computeEtaSeconds(5000, 0), null);
  assert.equal(formatEta(computeEtaSeconds(5000, 1000)), '5 ثانیه');
  assert.equal(formatEta(75), '1 دقیقه و 15 ثانیه');
});

test('getFeatureAnalysisStageLabel reflects OpenAI/provider milestones cleanly', () => {
  assert.match(
    getFeatureAnalysisStageLabel({ ...INITIAL_FEATURE_PROGRESS, providerLabel: 'OpenAI' }),
    /OpenAI/
  );
  assert.match(
    getFeatureAnalysisStageLabel({
      ...INITIAL_FEATURE_PROGRESS,
      phase: 'thinking',
      providerLabel: 'OpenAI',
    }),
    /OpenAI/
  );
  assert.match(
    getFeatureAnalysisStageLabel({
      ...INITIAL_FEATURE_PROGRESS,
      phase: 'generating',
      hasSteps: true,
      discoveredStepsCount: 3,
      providerLabel: 'Anthropic',
    }),
    /3 گام.*Anthropic|Anthropic.*3 گام/
  );
  assert.match(
    getFeatureAnalysisStageLabel({
      ...INITIAL_FEATURE_PROGRESS,
      phase: 'done',
      providerLabel: 'Gemini',
    }),
    /تکمیل شد/
  );
});

test('thinking stage labels evolve with elapsedSeconds and preserve failover hints', () => {
  const initialSendHint = 'در حال ارسال درخواست مستقیم به Gemini (gemini-4-helium)...';
  assert.match(
    getAiAnalysisStageLabel({
      ...INITIAL_AI_PROGRESS,
      phase: 'thinking',
      elapsedSeconds: 45,
      statusHint: initialSendHint,
    }),
    /داستان معماری فارسی/
  );
  assert.match(
    getAiAnalysisStageLabel({
      ...INITIAL_AI_PROGRESS,
      phase: 'thinking',
      elapsedSeconds: 90,
      statusHint: 'مدل gemini-4-helium پاسخ نداد؛ در حال دریافت سریع پاسخ از gemini-3.5-flash-lite...',
    }),
    /gemini-3\.5-flash-lite/
  );
  assert.match(
    getFeatureAnalysisStageLabel({
      ...INITIAL_FEATURE_PROGRESS,
      phase: 'thinking',
      elapsedSeconds: 35,
      providerLabel: 'Gemini',
      statusHint: initialSendHint,
    }),
    /روایت آموزشی/
  );
});


