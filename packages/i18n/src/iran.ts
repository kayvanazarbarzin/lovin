// Iran-specific address data (T-536). The 31 provinces have stable codes stored on accounts; their
// names are UI texts (`province.<code>` in the message bundles), so a tenant may rename them like
// any other text. A postal code is ten digits, typed in any digit set, with spaces or dashes.
import { toLatinDigits } from './text.ts';

export const IRAN_PROVINCES = [
  'alborz',
  'ardabil',
  'bushehr',
  'chaharmahal_bakhtiari',
  'east_azerbaijan',
  'fars',
  'gilan',
  'golestan',
  'hamadan',
  'hormozgan',
  'ilam',
  'isfahan',
  'kerman',
  'kermanshah',
  'khuzestan',
  'kohgiluyeh_boyer_ahmad',
  'kurdistan',
  'lorestan',
  'markazi',
  'mazandaran',
  'north_khorasan',
  'qazvin',
  'qom',
  'razavi_khorasan',
  'semnan',
  'sistan_baluchestan',
  'south_khorasan',
  'tehran',
  'west_azerbaijan',
  'yazd',
  'zanjan',
] as const;
export type IranProvince = (typeof IRAN_PROVINCES)[number];

export const isIranProvince = (value: string): value is IranProvince =>
  (IRAN_PROVINCES as readonly string[]).includes(value);

/** Latin digits without spaces or dashes: `۱۲۳۴۵-۶۷۸۹۰` → `1234567890`. */
export const normalizePostalCode = (value: string) => toLatinDigits(value).replace(/[\s-]/gu, '');

export const isIranPostalCode = (value: string) => /^\d{10}$/u.test(value);
