// The 13 Brand Core sections (PRD CNT-001, T-312). Text is Persian-normalized at the edge; lists
// are short phrases. The logo is a file id (the asset library of T-314 will own those files).
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';

const text = z.string().trim().max(5_000).transform(normalizePersian);
const phrase = z.string().trim().min(1).max(500).transform(normalizePersian);
const phrases = z.array(phrase).max(50);
const colour = z.strictObject({
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/u),
  name: z.string().trim().max(100).transform(normalizePersian),
});

export const coreSections = z.strictObject({
  audience: text,
  value_proposition: text,
  personality: text,
  tone: text,
  key_messages: phrases,
  pillars: phrases,
  colours: z.array(colour).max(20),
  logo_asset_id: z.guid().nullable(),
  words: z.strictObject({ allowed: phrases, forbidden: phrases }),
  ctas: phrases,
  legal_requirements: phrases,
  red_lines: phrases,
  sources: phrases,
});

export type CoreSections = z.infer<typeof coreSections>;
