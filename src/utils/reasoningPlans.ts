export type ReasoningLevel = 'low' | 'medium' | 'high';

export interface ReasoningPlan {
  id: ReasoningLevel;
  title: string;
  levelLabel: string;
  highlightLabel: string;
  description: string;
  estimatedTime: string;
  maxRankedFiles: number;
  maxKeyEdges: number;
  maxIndexedSamples: number;
  maxSymbolsPerFile: number;
  maxCommunities: number;
  maxCommunitySamples: number;
  maxSummaryLines: number;
  maxDigestChars: number;
  maxFeatureSeeds: number;
  maxMapCandidates: number;
  storyWordRange: string;
  chaptersRange: string;
  featuresRange: string;
  walkthroughStepsRange: string;
  systemHint: string;
}

export const REASONING_PLANS: Record<ReasoningLevel, ReasoningPlan> = {
  low: {
    id: 'low',
    title: 'پلن سریع',
    levelLabel: 'استدلال سبک (Low)',
    highlightLabel: 'سرعت بالا',
    description: 'تمرکز بر فایل‌های ورودی اصلی و مسیرهای کلیدی برای دریافت سریع خلاصه و قابلیت‌ها.',
    estimatedTime: 'حدود ۵ تا ۱۰ ثانیه',
    maxRankedFiles: 40,
    maxKeyEdges: 85,
    maxIndexedSamples: 45,
    maxSymbolsPerFile: 5,
    maxCommunities: 12,
    maxCommunitySamples: 6,
    maxSummaryLines: 6,
    maxDigestChars: 16_000,
    maxFeatureSeeds: 10,
    maxMapCandidates: 5,
    storyWordRange: '۱۲۰ تا ۱۶۰ کلمه',
    chaptersRange: '۳ فصل کوتاه',
    featuresRange: '۵ تا ۹ قابلیت اصلی',
    walkthroughStepsRange: '۳ تا ۵ گام متمرکز',
    systemHint: 'تحلیل را سریع، فشرده و متمرکز بر مهم‌ترین مسیرهای پروژه نگه دارید.',
  },
  medium: {
    id: 'medium',
    title: 'پلن متعادل',
    levelLabel: 'استدلال متوسط (Medium)',
    highlightLabel: 'پیشنهادی',
    description: 'تعادل استاندارد بین دقت معماری، روایت داستانی روان و سرعت تحلیل پروژه.',
    estimatedTime: 'حدود ۱۲ تا ۲۵ ثانیه',
    maxRankedFiles: 80,
    maxKeyEdges: 170,
    maxIndexedSamples: 95,
    maxSymbolsPerFile: 6,
    maxCommunities: 18,
    maxCommunitySamples: 8,
    maxSummaryLines: 8,
    maxDigestChars: 32_000,
    maxFeatureSeeds: 18,
    maxMapCandidates: 6,
    storyWordRange: '۱۸۰ تا ۲۶۰ کلمه',
    chaptersRange: '۳ تا ۵ فصل',
    featuresRange: '۸ تا ۱۶ قابلیت کلیدی',
    walkthroughStepsRange: '۴ تا ۷ گام مرتب',
    systemHint: 'تعادل کامل بین دقت معماری، پوشش ماژول‌های مختلف، عمق توضیح و سرعت پاسخ برقرار کنید.',
  },
  high: {
    id: 'high',
    title: 'پلن عمیق',
    levelLabel: 'استدلال بالا (High)',
    highlightLabel: 'تحلیل جامع',
    description: 'بررسی عمیق وابستگی‌های بین‌ماژولی، تمام گره‌های مهم و جزئیات دقیق جریان اجرا.',
    estimatedTime: 'حدود ۲۵ تا ۵۰ ثانیه',
    maxRankedFiles: 120,
    maxKeyEdges: 240,
    maxIndexedSamples: 140,
    maxSymbolsPerFile: 8,
    maxCommunities: 24,
    maxCommunitySamples: 10,
    maxSummaryLines: 10,
    maxDigestChars: 52_000,
    maxFeatureSeeds: 28,
    maxMapCandidates: 8,
    storyWordRange: '۲۵۰ تا ۳۴۰ کلمه',
    chaptersRange: '۴ تا ۶ فصل جامع',
    featuresRange: '۱۲ تا ۲۴ قابلیت دقیق',
    walkthroughStepsRange: '۵ تا ۸ گام دقیق و خط‌به‌خط',
    systemHint: 'عمیق‌ترین تحلیل معماری، پوشش تمام دامنه‌های واقعی پروژه و روابط بین ماژول‌ها را استخراج کنید.',
  },
};

export const REASONING_PLAN_LIST: ReasoningPlan[] = [
  REASONING_PLANS.low,
  REASONING_PLANS.medium,
  REASONING_PLANS.high,
];

export function normalizeReasoningLevel(value: unknown): ReasoningLevel {
  if (value === 'low' || value === 'medium' || value === 'high') {
    return value;
  }
  return 'medium';
}

export function getReasoningPlan(level: unknown): ReasoningPlan {
  return REASONING_PLANS[normalizeReasoningLevel(level)];
}

/**
 * Computes a project-size-aware feature count target so large multi-domain repos
 * are never artificially squeezed into 6-12 features.
 */
export function computeFeatureCountRange(
  level: ReasoningLevel,
  rankedFilesCount: number,
  communityCount: number,
  seedCount = 0
): { min: number; max: number; label: string } {
  const safeFiles = Math.max(1, rankedFilesCount);
  const safeSignal = Math.max(safeFiles / (level === 'low' ? 6 : level === 'medium' ? 4.5 : 3.4), communityCount, seedCount * 0.85);

  if (level === 'low') {
    const min = Math.min(6, Math.max(3, Math.round(safeSignal * 0.65)));
    const max = Math.min(10, Math.max(min + 2, Math.round(safeSignal)));
    return { min, max, label: `${min} تا ${max} قابلیت اصلی` };
  }
  if (level === 'high') {
    const min = Math.min(14, Math.max(6, Math.round(safeSignal * 0.65)));
    const max = Math.min(28, Math.max(min + 4, Math.round(safeSignal * 1.15)));
    return { min, max, label: `${min} تا ${max} قابلیت واقعی و متمایز` };
  }
  const min = Math.min(10, Math.max(4, Math.round(safeSignal * 0.65)));
  const max = Math.min(18, Math.max(min + 3, Math.round(safeSignal * 1.05)));
  return { min, max, label: `${min} تا ${max} قابلیت واقعی و کلیدی` };
}
