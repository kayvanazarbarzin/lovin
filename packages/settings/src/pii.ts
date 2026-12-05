// PII finder/masker (T-307, AI-006): Iranian phone numbers, national ids (checksum), bank cards
// (Luhn) and email addresses, in Latin, Persian or Arabic digits. Used by the log redactor (every
// string) and by AI replies (kinds the reader has no field grant for). A masked value keeps only
// its last 4 characters, like a `mask` field policy.
export const PII_KINDS = ['phone', 'national_id', 'card', 'email'] as const;
export type PiiKind = (typeof PII_KINDS)[number];

const D = '[0-9۰-۹٠-٩]';
// Not glued to another digit or Latin letter (ids, hashes and UUIDs stay intact).
const START = '(?<![0-9A-Za-z۰-۹٠-٩])';
const END = '(?![0-9A-Za-z۰-۹٠-٩])';
const SEP = '[ -]?';
const PATTERNS: [PiiKind, RegExp][] = [
  ['card', new RegExp(`${START}${D}{4}(?:${SEP}${D}{4}){3}${END}`, 'g')],
  [
    'phone',
    new RegExp(
      `(?:\\+98|0098|(?<![0-9A-Za-z۰-۹٠-٩+])[0۰٠])${SEP}${D}{2,3}${SEP}${D}{3,4}${SEP}${D}{4}${END}`,
      'g',
    ),
  ],
  ['national_id', new RegExp(`${START}${D}{10}${END}`, 'g')],
  ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
];

const latin = (text: string) =>
  text
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
const digitsOf = (text: string) => latin(text).replace(/\D/g, '');

function luhn(digits: string) {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

function nationalIdValid(digits: string) {
  if (/^(\d)\1{9}$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 9; index++) sum += Number(digits[index]) * (10 - index);
  const remainder = sum % 11;
  const check = Number(digits[9]);
  return remainder < 2 ? check === remainder : check === 11 - remainder;
}

function isPii(kind: PiiKind, value: string) {
  const digits = digitsOf(value);
  if (kind === 'card') return luhn(digits);
  if (kind === 'phone') return /^0[1-9]\d{9}$/.test(digits.replace(/^(00)?98/, '0'));
  if (kind === 'national_id') return nationalIdValid(digits);
  return true;
}

function mask(value: string) {
  const characters = [...value];
  const hidden = Math.max(characters.length - 4, 0);
  return '*'.repeat(hidden) + characters.slice(hidden).join('');
}

/** `text` with PII of the given kinds (default all) masked, and the kinds that were found. */
export function maskPii(text: string, kinds: readonly PiiKind[] = PII_KINDS) {
  const found = new Set<PiiKind>();
  let result = text;
  for (const [kind, pattern] of PATTERNS) {
    if (!kinds.includes(kind)) continue;
    result = result.replace(pattern, (value) => {
      if (!isPii(kind, value)) return value;
      found.add(kind);
      return mask(value);
    });
  }
  return { text: result, found: [...found] };
}
