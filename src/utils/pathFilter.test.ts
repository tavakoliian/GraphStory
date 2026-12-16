import test from 'node:test';
import assert from 'node:assert/strict';
import { hasIgnoredDirSegment, shouldIgnorePath } from './pathFilter';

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
});
