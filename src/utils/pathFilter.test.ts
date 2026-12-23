import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasIgnoredDirSegment,
  isLowPriorityNoiseFile,
  shouldIgnorePath,
} from './pathFilter';

test('hasIgnoredDirSegment detects node_modules in root, nested, and Windows paths', () => {
  assert.equal(hasIgnoredDirSegment('node_modules/react/index.js'), true);
  assert.equal(hasIgnoredDirSegment('my-app/node_modules/lodash/fp.js'), true);
  assert.equal(hasIgnoredDirSegment('packages/web/node_modules/vite/dist/node/index.js'), true);
  assert.equal(hasIgnoredDirSegment('my-app\\node_modules\\express\\index.js'), true);
  assert.equal(hasIgnoredDirSegment('src/components/App.tsx'), false);
  assert.equal(hasIgnoredDirSegment('src/node_modules_helper.ts'), false);
});

test('shouldIgnorePath excludes ignored directories and lockfiles while keeping source files', () => {
  assert.equal(shouldIgnorePath('node_modules/pkg/index.ts'), true);
  assert.equal(shouldIgnorePath('dist/bundle.js'), true);
  assert.equal(shouldIgnorePath('.git/config'), true);
  assert.equal(shouldIgnorePath('package-lock.json'), true);
  assert.equal(shouldIgnorePath('src/utils/theme.ts'), false);
  assert.equal(shouldIgnorePath('commands_test.go'), false);
});

test('isLowPriorityNoiseFile detects Go _test.go files without false positives', () => {
  // Go test files (root, nested, Windows slashes, case-insensitive)
  assert.equal(isLowPriorityNoiseFile('commands_test.go'), true);
  assert.equal(isLowPriorityNoiseFile('internal/pool/pool_test.go'), true);
  assert.equal(isLowPriorityNoiseFile('maintnotifications\\e2e\\slot_keys_test.go'), true);
  assert.equal(isLowPriorityNoiseFile('REDIS_TEST.GO'), true);
  assert.equal(isLowPriorityNoiseFile('_test.go'), true);

  // Production Go files must NOT be flagged
  assert.equal(isLowPriorityNoiseFile('command.go'), false);
  assert.equal(isLowPriorityNoiseFile('redis.go'), false);
  assert.equal(isLowPriorityNoiseFile('test.go'), false);
  assert.equal(isLowPriorityNoiseFile('contest.go'), false);
  assert.equal(isLowPriorityNoiseFile('abtest.go'), false);
  assert.equal(isLowPriorityNoiseFile('redis_test_helper.go'), false);
  assert.equal(isLowPriorityNoiseFile('commands_test.go.bak'), false);

  // Existing JS/TS/noise patterns remain intact
  assert.equal(isLowPriorityNoiseFile('src/utils/foo.test.ts'), true);
  assert.equal(isLowPriorityNoiseFile('src/utils/foo.spec.tsx'), true);
  assert.equal(isLowPriorityNoiseFile('src/__tests__/bar.ts'), true);
  assert.equal(isLowPriorityNoiseFile('src/services/auth.ts'), false);
});
