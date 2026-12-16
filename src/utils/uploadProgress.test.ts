import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTransferSpeedBps,
  computeAnalyzingProgress,
  computeEtaSeconds,
  computeReadingProgress,
  computeUploadingProgress,
  formatBytes,
  formatEta,
  formatTransferSpeed,
} from './uploadProgress';

test('calculateTransferSpeedBps calculates bytes per second safely', () => {
  assert.equal(calculateTransferSpeedBps(0, 500), 0);
  assert.equal(calculateTransferSpeedBps(1024 * 100, 1000), 102400);
  assert.equal(calculateTransferSpeedBps(5000, 0), 500000);
});

test('computeUploadingProgress calculates overall percent, upload percent, and remaining bytes', () => {
  const half = computeUploadingProgress(500, 1000);
  assert.equal(half.uploadPercent, 50);
  assert.equal(half.remainingBytes, 500);
  assert.equal(half.overallPercent, 48);

  const done = computeUploadingProgress(1000, 1000);
  assert.equal(done.uploadPercent, 100);
  assert.equal(done.remainingBytes, 0);
  assert.equal(done.overallPercent, 65);
});

test('computeReadingProgress and computeAnalyzingProgress stay within phase bounds', () => {
  assert.equal(computeReadingProgress(0, 100), 4);
  assert.equal(computeReadingProgress(100, 100), 30);
  assert.equal(computeAnalyzingProgress(0), 65);
  assert.ok(computeAnalyzingProgress(30000) <= 88);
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
