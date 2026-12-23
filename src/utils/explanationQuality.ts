import type { FeatureWalkthrough, LineExplanationRole } from '../types/graphify';

const ROLE_LABELS: Record<LineExplanationRole, string> = {
  guard: 'شرط نگهبان',
  validation: 'اعتبارسنجی',
  transform: 'تبدیل داده',
  call: 'فراخوانی',
  state: 'تغییر وضعیت',
  io: 'ورودی / خروجی',
  error: 'مدیریت خطا',
  return: 'خروجی نهایی',
};

export function getLineRoleLabel(role?: LineExplanationRole): string {
  if (!role) return '';
  return ROLE_LABELS[role] ?? '';
}

/**
 * Flags shallow explanations that are too short or merely echo the function name
 * without explaining behavior, purpose, or data change.
 */
export function isShallowSymbolEcho(text: string, symbolName?: string): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 22) return true;
  if (!symbolName) return false;
  const sym = symbolName.trim().toLowerCase();
  if (!sym || sym.length < 3) return false;
  const normalizedText = cleaned.toLowerCase();
  if (normalizedText.includes(sym) && cleaned.length < sym.length + 28) {
    return true;
  }
  return false;
}

export interface WalkthroughPedagogyAssessment {
  hasFeatureGoal: boolean;
  hasAnalogy: boolean;
  stepsCount: number;
  stepsWithWhy: number;
  stepsWithInputs: number;
  stepsWithOutputs: number;
  stepsWithChallenge: number;
  stepsWithFailureImpact: number;
  stepsWithExample: number;
  totalLines: number;
  linesWithWhy: number;
  avgNarrationLength: number;
  needsDeeperRefresh: boolean;
}

/**
 * Evaluates whether a walkthrough carries deep beginner-first pedagogical metadata
 * (goal, inputs/outputs, challenge solved, why-it-exists, failure impact, concrete
 * examples, per-line rationale, and detailed spoken narration).
 */
export function assessWalkthroughPedagogy(
  walkthrough: FeatureWalkthrough
): WalkthroughPedagogyAssessment {
  const steps = walkthrough.steps ?? [];
  let stepsWithWhy = 0;
  let stepsWithInputs = 0;
  let stepsWithOutputs = 0;
  let stepsWithChallenge = 0;
  let stepsWithFailureImpact = 0;
  let stepsWithExample = 0;
  let totalLines = 0;
  let linesWithWhy = 0;
  let totalNarrationChars = 0;

  for (const step of steps) {
    if (step.whyItExists && step.whyItExists.trim().length > 10) stepsWithWhy += 1;
    if (step.inputsDetail && step.inputsDetail.trim().length > 10) stepsWithInputs += 1;
    if (step.outputsDetail && step.outputsDetail.trim().length > 10) stepsWithOutputs += 1;
    if (step.challengeSolved && step.challengeSolved.trim().length > 10) stepsWithChallenge += 1;
    if (step.ifRemovedOrFails && step.ifRemovedOrFails.trim().length > 10) {
      stepsWithFailureImpact += 1;
    }
    if (step.concreteExample && step.concreteExample.trim().length > 8) {
      stepsWithExample += 1;
    }
    totalNarrationChars += (step.narration ?? '').trim().length;
    for (const line of step.lineExplanations ?? []) {
      totalLines += 1;
      if (line.why && line.why.trim().length > 8) linesWithWhy += 1;
    }
  }

  const avgNarrationLength = steps.length > 0 ? Math.round(totalNarrationChars / steps.length) : 0;
  const hasFeatureGoal = Boolean(walkthrough.featureGoal && walkthrough.featureGoal.trim().length > 10);
  const hasAnalogy = Boolean(walkthrough.analogy && walkthrough.analogy.trim().length > 8);
  const needsDeeperRefresh =
    steps.length > 0 &&
    stepsWithWhy === 0 &&
    stepsWithInputs === 0 &&
    stepsWithFailureImpact === 0 &&
    linesWithWhy === 0;

  return {
    hasFeatureGoal,
    hasAnalogy,
    stepsCount: steps.length,
    stepsWithWhy,
    stepsWithInputs,
    stepsWithOutputs,
    stepsWithChallenge,
    stepsWithFailureImpact,
    stepsWithExample,
    totalLines,
    linesWithWhy,
    avgNarrationLength,
    needsDeeperRefresh,
  };
}
