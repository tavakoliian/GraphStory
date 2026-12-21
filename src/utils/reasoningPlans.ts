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
    maxRankedFiles: 35,
    maxKeyEdges: 70,
    maxIndexedSamples: 45,
    maxSymbolsPerFile: 5,
    maxCommunities: 12,
    maxCommunitySamples: 6,
    maxSummaryLines: 6,
    maxDigestChars: 16_000,
    storyWordRange: '۱۲۰ تا ۱۶۰ کلمه',
    chaptersRange: '۳ فصل کوتاه',
    featuresRange: '۴ تا ۶ قابلیت اصلی',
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
    maxRankedFiles: 65,
    maxKeyEdges: 140,
    maxIndexedSamples: 90,
    maxSymbolsPerFile: 6,
    maxCommunities: 16,
    maxCommunitySamples: 8,
    maxSummaryLines: 8,
    maxDigestChars: 28_000,
    storyWordRange: '۱۸۰ تا ۲۶۰ کلمه',
    chaptersRange: '۳ تا ۵ فصل',
    featuresRange: '۶ تا ۱۰ قابلیت کلیدی',
    walkthroughStepsRange: '۴ تا ۷ گام مرتب',
    systemHint: 'تعادل کامل بین دقت معماری، عمق توضیح و سرعت پاسخ برقرار کنید.',
  },
  high: {
    id: 'high',
    title: 'پلن عمیق',
    levelLabel: 'استدلال بالا (High)',
    highlightLabel: 'تحلیل جامع',
    description: 'بررسی عمیق وابستگی‌های بین‌ماژولی، تمام گره‌های مهم و جزئیات دقیق جریان اجرا.',
    estimatedTime: 'حدود ۲۵ تا ۵۰ ثانیه',
    maxRankedFiles: 95,
    maxKeyEdges: 210,
    maxIndexedSamples: 130,
    maxSymbolsPerFile: 8,
    maxCommunities: 20,
    maxCommunitySamples: 10,
    maxSummaryLines: 10,
    maxDigestChars: 42_000,
    storyWordRange: '۲۵۰ تا ۳۴۰ کلمه',
    chaptersRange: '۴ تا ۶ فصل جامع',
    featuresRange: '۸ تا ۱۲ قابلیت دقیق',
    walkthroughStepsRange: '۵ تا ۸ گام دقیق و خط‌به‌خط',
    systemHint: 'عمیق‌ترین تحلیل معماری، روابط بین ماژول‌ها و جزئیات اجرایی کد را استخراج کنید.',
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
