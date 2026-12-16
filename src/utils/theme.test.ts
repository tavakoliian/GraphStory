import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyThemeToDocument,
  resolveInitialTheme,
  toggleThemeMode,
} from './theme';

test('resolveInitialTheme prefers explicit stored value over system preference', () => {
  assert.equal(resolveInitialTheme('dark', false), 'dark');
  assert.equal(resolveInitialTheme('light', true), 'light');
});

test('resolveInitialTheme falls back to system preference when storage is empty or invalid', () => {
  assert.equal(resolveInitialTheme(null, true), 'dark');
  assert.equal(resolveInitialTheme(null, false), 'light');
  assert.equal(resolveInitialTheme('invalid', true), 'dark');
  assert.equal(resolveInitialTheme(undefined, false), 'light');
});

test('toggleThemeMode switches between light and dark', () => {
  assert.equal(toggleThemeMode('light'), 'dark');
  assert.equal(toggleThemeMode('dark'), 'light');
});

test('applyThemeToDocument toggles dark class and data-theme attribute cleanly', () => {
  const classes = new Set<string>();
  const fakeRoot = {
    classList: {
      add: (cls: string) => classes.add(cls),
      remove: (cls: string) => classes.delete(cls),
    },
    dataset: {} as Record<string, string>,
  } as unknown as HTMLElement;

  applyThemeToDocument('dark', fakeRoot);
  assert.equal(classes.has('dark'), true);
  assert.equal(fakeRoot.dataset.theme, 'dark');

  applyThemeToDocument('light', fakeRoot);
  assert.equal(classes.has('dark'), false);
  assert.equal(fakeRoot.dataset.theme, 'light');
});
