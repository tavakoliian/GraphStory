import type { AiProviderId } from './aiProviderSettings';

export type GeminiVoiceOption = 'Kore' | 'Puck' | 'Charon' | 'Zephyr' | 'Fenrir';

export type OpenAiVoiceOption =
  | 'coral'
  | 'nova'
  | 'alloy'
  | 'ash'
  | 'ballad'
  | 'echo'
  | 'fable'
  | 'onyx'
  | 'sage'
  | 'shimmer'
  | 'verse';

export interface VoiceChoice {
  id: GeminiVoiceOption | OpenAiVoiceOption;
  label: string;
  shortLabel: string;
}

export const GEMINI_VOICE_CHOICES: VoiceChoice[] = [
  { id: 'Kore', label: 'Kore (روان و متعادل)', shortLabel: 'Kore' },
  { id: 'Zephyr', label: 'Zephyr (گرم و داستانی)', shortLabel: 'Zephyr' },
  { id: 'Puck', label: 'Puck (پرانرژی و شفاف)', shortLabel: 'Puck' },
  { id: 'Charon', label: 'Charon (عمیق و مستند)', shortLabel: 'Charon' },
  { id: 'Fenrir', label: 'Fenrir (جدی و فنی)', shortLabel: 'Fenrir' },
];

export const OPENAI_VOICE_CHOICES: VoiceChoice[] = [
  { id: 'coral', label: 'coral (گرم و طبیعی)', shortLabel: 'coral' },
  { id: 'nova', label: 'nova (روان و شفاف)', shortLabel: 'nova' },
  { id: 'alloy', label: 'alloy (متعادل و رسمی)', shortLabel: 'alloy' },
  { id: 'sage', label: 'sage (آرام و آموزشی)', shortLabel: 'sage' },
  { id: 'onyx', label: 'onyx (عمیق و مستند)', shortLabel: 'onyx' },
  { id: 'echo', label: 'echo (واضح و فنی)', shortLabel: 'echo' },
  { id: 'fable', label: 'fable (داستانی)', shortLabel: 'fable' },
  { id: 'shimmer', label: 'shimmer (لطیف و خوانا)', shortLabel: 'shimmer' },
  { id: 'ash', label: 'ash (متین و دقیق)', shortLabel: 'ash' },
  { id: 'ballad', label: 'ballad (روایی)', shortLabel: 'ballad' },
  { id: 'verse', label: 'verse (پویا و زنده)', shortLabel: 'verse' },
];

export const GEMINI_VOICE_SET = new Set<string>(GEMINI_VOICE_CHOICES.map((v) => v.id));
export const OPENAI_VOICE_SET = new Set<string>(OPENAI_VOICE_CHOICES.map((v) => v.id));
export const OPENAI_CLASSIC_VOICE_SET = new Set<string>([
  'alloy',
  'echo',
  'fable',
  'onyx',
  'nova',
  'shimmer',
]);

const GEMINI_TO_OPENAI_VOICE: Record<string, OpenAiVoiceOption> = {
  Kore: 'coral',
  Zephyr: 'nova',
  Puck: 'verse',
  Charon: 'onyx',
  Fenrir: 'echo',
};

const OPENAI_TO_GEMINI_VOICE: Record<string, GeminiVoiceOption> = {
  coral: 'Kore',
  nova: 'Zephyr',
  alloy: 'Kore',
  sage: 'Kore',
  onyx: 'Charon',
  echo: 'Fenrir',
  fable: 'Zephyr',
  shimmer: 'Kore',
  ash: 'Charon',
  ballad: 'Zephyr',
  verse: 'Puck',
};

const OPENAI_TO_CLASSIC_VOICE: Record<string, 'alloy' | 'echo' | 'fable' | 'onyx' | 'nova' | 'shimmer'> = {
  coral: 'nova',
  ash: 'onyx',
  ballad: 'fable',
  sage: 'alloy',
  verse: 'echo',
};

export function getVoiceChoicesForProvider(provider: AiProviderId): VoiceChoice[] {
  return provider === 'openai' ? OPENAI_VOICE_CHOICES : GEMINI_VOICE_CHOICES;
}

export function resolveVoiceForProvider(
  voice: string | undefined,
  provider: AiProviderId
): GeminiVoiceOption | OpenAiVoiceOption {
  if (provider === 'openai') {
    if (voice && OPENAI_VOICE_SET.has(voice)) return voice as OpenAiVoiceOption;
    if (voice && GEMINI_TO_OPENAI_VOICE[voice]) return GEMINI_TO_OPENAI_VOICE[voice];
    return 'coral';
  }
  if (voice && GEMINI_VOICE_SET.has(voice)) return voice as GeminiVoiceOption;
  if (voice && OPENAI_TO_GEMINI_VOICE[voice]) return OPENAI_TO_GEMINI_VOICE[voice];
  return 'Kore';
}

export function normalizeOpenAiTtsVoice(
  voice: string | undefined,
  legacyModel: boolean
): OpenAiVoiceOption {
  const resolved = resolveVoiceForProvider(voice, 'openai') as OpenAiVoiceOption;
  if (!legacyModel) return resolved;
  if (OPENAI_CLASSIC_VOICE_SET.has(resolved)) return resolved;
  return OPENAI_TO_CLASSIC_VOICE[resolved] ?? 'nova';
}
