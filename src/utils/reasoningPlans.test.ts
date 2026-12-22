import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REASONING_PLAN_LIST,
  computeFeatureCountRange,
  getReasoningPlan,
  normalizeReasoningLevel,
} from './reasoningPlans';

test('normalizeReasoningLevel accepts low/medium/high and defaults invalid inputs to medium', () => {
  assert.equal(normalizeReasoningLevel('low'), 'low');
  assert.equal(normalizeReasoningLevel('medium'), 'medium');
  assert.equal(normalizeReasoningLevel('high'), 'high');
  assert.equal(normalizeReasoningLevel('minimal'), 'medium');
  assert.equal(normalizeReasoningLevel(undefined), 'medium');
});

test('getReasoningPlan scales digest and feature depth progressively across low, medium, and high', () => {
  const low = getReasoningPlan('low');
  const med = getReasoningPlan('medium');
  const high = getReasoningPlan('high');

  assert.equal(REASONING_PLAN_LIST.length, 3);
  assert.ok(low.maxRankedFiles < med.maxRankedFiles && med.maxRankedFiles < high.maxRankedFiles);
  assert.ok(low.maxKeyEdges < med.maxKeyEdges && med.maxKeyEdges < high.maxKeyEdges);
  assert.ok(low.maxIndexedSamples < med.maxIndexedSamples && med.maxIndexedSamples < high.maxIndexedSamples);
});

test('computeFeatureCountRange expands beyond 12 features for large multi-domain repos', () => {
  const smallLow = computeFeatureCountRange('low', 12, 3, 4);
  const largeHigh = computeFeatureCountRange('high', 95, 16, 20);
  assert.ok(smallLow.max <= 10);
  assert.ok(largeHigh.max >= 20 && largeHigh.max <= 28);
  assert.ok(largeHigh.min > smallLow.min);
});
