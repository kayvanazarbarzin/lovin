// Brand Core as the /content/brands page uses it (T-312 API): the 13 sections as form fields (a
// list = one item per line, a colour = "#RRGGBB name"), the diff of two versions per field, and
// which steps a version offers. The API still validates and decides every step.

export type CoreStatus = 'draft' | 'approved' | 'retired';

export interface CoreSections {
  audience: string;
  value_proposition: string;
  personality: string;
  tone: string;
  key_messages: string[];
  pillars: string[];
  colours: { hex: string; name: string }[];
  logo_asset_id: string | null;
  words: { allowed: string[]; forbidden: string[] };
  ctas: string[];
  legal_requirements: string[];
  red_lines: string[];
  sources: string[];
}

export interface CoreVersion {
  id: string;
  brand_id: string;
  number: number;
  status: CoreStatus;
  sections: CoreSections;
  restored_from: string | null;
  created_by: string;
  created_at: string;
  approved_by: string | null;
  approved_at: string | null;
}

export interface Brand {
  id: string;
  business_unit_id: string;
  name: string;
  version: number;
}

/** A business unit that can still get a brand (GET /brands/units). */
export interface BrandUnit {
  id: string;
  name: string;
}

export const BRAND_NAME_MAX = 200;

export const TEXT_FIELDS = ['audience', 'value_proposition', 'personality', 'tone'] as const;
export const LIST_FIELDS = [
  'key_messages',
  'pillars',
  'colours',
  'words_allowed',
  'words_forbidden',
  'ctas',
  'legal_requirements',
  'red_lines',
  'sources',
] as const;
export const FIELDS = [...TEXT_FIELDS, 'logo_asset_id', ...LIST_FIELDS] as const;
export type FieldKey = (typeof FIELDS)[number];
export type CoreForm = Record<FieldKey, string>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const COLOUR = /^(#[0-9a-f]{6})(?:\s+(.*))?$/iu;
export const TEXT_MAX = 5_000;
export const ITEM_MAX = 500;

export const EMPTY_SECTIONS: CoreSections = {
  audience: '',
  value_proposition: '',
  personality: '',
  tone: '',
  key_messages: [],
  pillars: [],
  colours: [],
  logo_asset_id: null,
  words: { allowed: [], forbidden: [] },
  ctas: [],
  legal_requirements: [],
  red_lines: [],
  sources: [],
};

const lines = (items: string[]) => items.join('\n');

export function toForm(sections: CoreSections): CoreForm {
  return {
    audience: sections.audience,
    value_proposition: sections.value_proposition,
    personality: sections.personality,
    tone: sections.tone,
    logo_asset_id: sections.logo_asset_id ?? '',
    key_messages: lines(sections.key_messages),
    pillars: lines(sections.pillars),
    colours: lines(sections.colours.map((colour) => `${colour.hex} ${colour.name}`.trim())),
    words_allowed: lines(sections.words.allowed),
    words_forbidden: lines(sections.words.forbidden),
    ctas: lines(sections.ctas),
    legal_requirements: lines(sections.legal_requirements),
    red_lines: lines(sections.red_lines),
    sources: lines(sections.sources),
  };
}

export const items = (value: string) =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function parseColours(value: string) {
  const colours = items(value).map((line) => COLOUR.exec(line));
  if (colours.some((match) => !match)) return null;
  return colours.map((match) => ({ hex: match?.[1] ?? '', name: (match?.[2] ?? '').trim() }));
}

/** The sections of a form, or the first field the API would refuse. */
export function fromForm(
  form: CoreForm,
): { ok: true; sections: CoreSections } | { ok: false; field: FieldKey } {
  const bad = TEXT_FIELDS.find((key) => form[key].trim().length > TEXT_MAX);
  if (bad) return { ok: false, field: bad };
  const longItem = LIST_FIELDS.find((key) =>
    items(form[key]).some((item) => item.length > ITEM_MAX),
  );
  if (longItem) return { ok: false, field: longItem };
  const logo = form.logo_asset_id.trim();
  if (logo && !UUID.test(logo)) return { ok: false, field: 'logo_asset_id' };
  const colours = parseColours(form.colours);
  if (!colours) return { ok: false, field: 'colours' };
  return {
    ok: true,
    sections: {
      audience: form.audience.trim(),
      value_proposition: form.value_proposition.trim(),
      personality: form.personality.trim(),
      tone: form.tone.trim(),
      key_messages: items(form.key_messages),
      pillars: items(form.pillars),
      colours,
      logo_asset_id: logo || null,
      words: { allowed: items(form.words_allowed), forbidden: items(form.words_forbidden) },
      ctas: items(form.ctas),
      legal_requirements: items(form.legal_requirements),
      red_lines: items(form.red_lines),
      sources: items(form.sources),
    },
  };
}

export type FieldDiff =
  | { field: FieldKey; kind: 'text'; before: string; after: string }
  | { field: FieldKey; kind: 'list'; added: string[]; removed: string[] };

const isList = (field: FieldKey) => (LIST_FIELDS as readonly string[]).includes(field);

/** The fields that differ from `before` to `after`, in form order. */
export function diffSections(before: CoreSections, after: CoreSections): FieldDiff[] {
  const [a, b] = [toForm(before), toForm(after)];
  return FIELDS.flatMap((field): FieldDiff[] => {
    if (a[field] === b[field]) return [];
    if (!isList(field)) return [{ field, kind: 'text', before: a[field], after: b[field] }];
    const [old, now] = [items(a[field]), items(b[field])];
    const added = now.filter((item) => !old.includes(item));
    const removed = old.filter((item) => !now.includes(item));
    return [{ field, kind: 'list', added, removed }];
  });
}

export type CoreStep = 'approve' | 'rollback';

export function stepsFor(version: CoreVersion, canManage: boolean): CoreStep[] {
  if (!canManage) return [];
  if (version.status === 'draft') return ['approve'];
  return version.status === 'retired' ? ['rollback'] : [];
}
