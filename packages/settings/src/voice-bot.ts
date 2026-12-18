// The voice bot's per-tenant setting (T-558, ADR-014 §5): the consent notice it plays first, its
// voice and speaker, the turns before it hands the caller to a person, and the bot minutes per
// Jalali month. The default 0 minutes keeps the bot silent, as STT's budget does; the flag
// `feature.cti.voice_bot` must be on as well. `handoff_extension` (T-559) is where cti-gateway sends a
// call the bot hands off (a queue or extension, in the connection's outbound context); empty: no
// redirect, the dialplan goes on after the bot. The bot never names the target itself. Speakers: those of `alifthi` whose round trip through
// the STT model stays ≤ 5 % CER in CI (voice-bot `test:tts`). VITS samples noise on every call, so
// psd_M40 and psd_M04 (0.8–6.2 % over runs, T-558) are left out; only the owner's `fleurs` passes.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const VOICE_BOT_KEY = 'cti.voice_bot';
export const VOICE_BOT_SPEAKERS = ['fleurs'] as const;
export const voiceBotSchema = z.strictObject({
  consent_text: z.string().min(10).max(600),
  voice: z.literal('alifthi'),
  speaker: z.enum(VOICE_BOT_SPEAKERS),
  max_turns: z.int().min(1).max(12),
  monthly_minutes: z.int().min(0).max(1_000_000),
  handoff_extension: z.string().regex(/^\d{0,20}$/).default(''),
});
export type VoiceBotSetting = z.infer<typeof voiceBotSchema>;
export const VOICE_BOT_DEFAULT: VoiceBotSetting = {
  consent_text:
    'سلام. پاسخ این تماس خودکار است و گفته‌های شما فقط برای پاسخ‌گویی پردازش می‌شود. ' +
    'برای صحبت با کارشناس، صفر را بزنید یا بگویید اپراتور.',
  voice: 'alifthi',
  speaker: 'fleurs',
  max_turns: 6,
  monthly_minutes: 0,
  handoff_extension: '',
};

export const VOICE_BOT_DEFINITION: SettingDefinition = {
  key: VOICE_BOT_KEY,
  valueType: 'json',
  scope: 'tenant',
  sensitivity: 'sensitive',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  defaultValue: VOICE_BOT_DEFAULT,
  labelFa: 'ربات صوتی: متن رضایت، صدا، سقف نوبت، دقیقه‌های ماهانه و مقصد انتقال به کارشناس',
};
