import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  actionWords,
  apiQuery,
  detailLines,
  pageHref,
  readCursor,
  readFilters,
  RECORD_TYPES,
  typeOptions,
  typeWords,
} from './audit-model.ts';

const t = translator('fa');
const ID = '0b8f6a52-6f0f-4c39-9f0e-2f6c1f3f8a11';
const ROOT = join(import.meta.dirname, '../../../../..');
// 1 and 2 Dey 1405 start in Tehran at these instants.
const DAY = '2026-12-21T20:30:00.000Z';
const NEXT_DAY = '2026-12-22T20:30:00.000Z';

/** Action codes the API builds at run time, so no literal names them. */
const BUILT = [
  ...['edit', 'delete', 'submit', 'activate', 'rollback'].map((step) => `ai.prompt.${step}`),
  ...['ingest', 'delete'].map((step) => `ai.knowledge.${step}`),
  ...['save', 'approve', 'rollback'].map((step) => `content.brand.core.${step}`),
  ...['validate', 'approve', 'deploy', 'rollback'].map((step) => `bpm.definition.${step}`),
  ...['contact', 'account', 'deal'].map((entity) => `crm.${entity}.create`),
  ...['quota', 'territory'].flatMap((entity) =>
    ['create', 'edit', 'delete'].map((step) => `sales.${entity}.${step}`),
  ),
  ...['draft', 'sent', 'approved', 'rejected', 'superseded', 'expired', 'accepted'].map(
    (state) => `sale.document.${state}`,
  ),
  'org.team.rename',
  'org.unit.rename',
  'cti.connection.configure.extensions',
  'auth.break_glass.sign_in',
];

function writtenActions(): string[] {
  const directory = join(ROOT, 'apps/api/src');
  const sources = readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter(
    (name) => name.endsWith('.ts') && !name.includes('.test.'),
  );
  return sources.flatMap((name) =>
    [...readFileSync(join(directory, name), 'utf8').matchAll(/action: '([a-z_]+(?:\.[a-z_]+)+)'/gu)]
      .map((match) => match[1] ?? '')
      .filter(Boolean),
  );
}

/** A refusal is recorded under the permission the caller lacked. */
const permissions = () =>
  readFileSync(join(ROOT, 'docs/security/permission-matrix.csv'), 'utf8')
    .split('\n')
    .slice(1)
    .map((line) => line.split(',')[0] ?? '')
    .filter(Boolean);

describe('audit log filters (T-612)', () => {
  it('keeps valid filters of the address and drops the rest', () => {
    const filters = readFilters({ from: DAY, type: 'lead', actor: ID, request: 'x', to: 'soon' });
    expect(filters).toEqual({ from: DAY, type: 'lead', actor: ID });
    expect(readFilters({ from: '', to: '', type: '', record: ['a', 'b'] })).toEqual({});
    expect(readCursor({ cursor: '42' })).toBe('42');
    expect(readCursor({ cursor: '42;drop' })).toBeUndefined();
  });

  it('asks the API up to the end of the last chosen day', () => {
    const query = new URLSearchParams(apiQuery({ from: DAY, to: DAY, record: 'r1' }, '42'));
    expect(Object.fromEntries(query)).toEqual({
      limit: '50',
      from: DAY,
      to: new Date(Date.parse(NEXT_DAY) - 1).toISOString(),
      entity_id: 'r1',
      cursor: '42',
    });
  });

  it('links to itself with the filters', () => {
    expect(pageHref({})).toBe('/admin/audit');
    expect(pageHref({ type: 'lead', actor: ID }, '42')).toBe(
      `/admin/audit?type=lead&actor=${ID}&cursor=42`,
    );
  });
});

describe('audit log words (T-612)', () => {
  it('has words for every action the API writes and every permission it refuses', () => {
    const codes = [...new Set([...writtenActions(), ...BUILT, ...permissions()])];
    expect(codes.length).toBeGreaterThan(200);
    expect(codes.filter((code) => actionWords(code, t) === code)).toEqual([]);
    expect(actionWords('crm.lead.edit', t)).toBe('سرنخ: ویرایش');
  });

  it('shows an unknown code as it is', () => {
    expect(actionWords('crm.lead.fly', t)).toBe('crm.lead.fly');
    expect(actionWords('odd', t)).toBe('odd');
    expect(typeWords('odd_type', t)).toBe('odd_type');
  });

  it('names every record type of the filter and adds one the address brings', () => {
    expect(RECORD_TYPES.filter((type) => typeWords(type, t) === type)).toEqual([]);
    const options = typeOptions(t, 'team');
    expect(options[0]).toEqual({ value: '', label: 'همهٔ رکوردها' });
    expect(options).toContainEqual({ value: 'crm.lead', label: 'سرنخ (درخواست‌های ردشده)' });
    expect(options.at(-1)).toEqual({ value: 'team', label: 'تیم' });
    expect(new Set(options.map((option) => option.value)).size).toBe(options.length);
  });

  it('lists the recorded details, a hidden value by name', () => {
    expect(detailLines({ fields: ['status'], phone: '[REDACTED]', status: 'new' }, t)).toEqual([
      { name: 'fields', value: '["status"]' },
      { name: 'phone', value: 'ثبت نشده' },
      { name: 'status', value: 'new' },
    ]);
    expect(detailLines(null, t)).toEqual([]);
  });
});
