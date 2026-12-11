import { toLatinDigits } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  documentActions,
  kindOf,
  readDiscount,
  readParagraphs,
  settling,
  stateKey,
  tokenOf,
  type SalesDocument,
} from './document-model.ts';

const quote = (state: string): SalesDocument => ({
  id: '00000000-0000-4000-8000-000000000001',
  version: 2,
  kind: 'quote',
  template_key: 'proposal',
  title: 'پیش‌فاکتور',
  paragraphs: ['متن'],
  discount_percent: 12,
  state,
  created_at: '2026-12-12T08:00:00Z',
});

describe('quote and contract pages (T-542)', () => {
  it('a proposal is a quote; a contract is a contract', () => {
    expect([kindOf('quote'), kindOf('proposal'), kindOf('contract')]).toEqual([
      'quote',
      'quote',
      'contract',
    ]);
  });

  it('only the worker states settle by themselves; unknown states have no label', () => {
    expect(['draft', 'approving', 'rejecting'].every(settling)).toBe(true);
    expect(['review', 'ready', 'sent', 'accepted'].some(settling)).toBe(false);
    expect(stateKey('review')).toBe('crm.document.state.review');
    expect(stateKey('archived')).toBeNull();
  });

  it("each step needs its kind's grant and the right state", () => {
    const all = () => true;
    expect(documentActions(quote('review'), all)).toEqual({
      decide: true,
      send: false,
      revise: true,
    });
    expect(documentActions(quote('viewed'), all)).toMatchObject({ decide: false, send: true });
    expect(documentActions(quote('draft'), all).revise).toBe(false);
    expect(documentActions(quote('accepted'), all)).toEqual({
      decide: false,
      send: false,
      revise: false,
    });
    const agent = (permission: string) => permission !== 'crm.quote.approve';
    expect(documentActions(quote('review'), agent).decide).toBe(false);
    const contractOnly = (permission: string) => permission.startsWith('crm.contract.');
    expect(documentActions(quote('ready'), contractOnly).send).toBe(false);
  });

  it('paragraphs are split on empty lines and bounded', () => {
    expect(readParagraphs('بند اول\nادامه\n\n  \n بند دوم ')).toEqual([
      'بند اول\nادامه',
      'بند دوم',
    ]);
    expect(readParagraphs('  \n\n ')).toBeNull();
    expect(readParagraphs(Array.from({ length: 41 }, () => 'x').join('\n\n'))).toBeNull();
    expect(readParagraphs('x'.repeat(2501))).toBeNull();
  });

  it('reads the discount with Persian digits; empty is no discount', () => {
    expect(readDiscount('۱۲٫۵', toLatinDigits)).toBe(12.5);
    expect(readDiscount('', toLatinDigits)).toBe(0);
    expect(readDiscount('100', toLatinDigits)).toBe(100);
    expect(readDiscount('101', toLatinDigits)).toBeNull();
    expect(readDiscount('1.234', toLatinDigits)).toBeNull();
  });

  it("takes the token from the API's link and refuses anything else", () => {
    const token = `0b6f6c4e-5e0b-4c1e-9a7d-2f1d3c4b5a69.${'A'.repeat(42)}_`;
    expect(tokenOf(`/api/v1/public/sales/documents/${token}`)).toBe(token);
    expect(tokenOf('/api/v1/public/sales/documents/../../admin')).toBeNull();
    expect(tokenOf(`/api/v1/public/sales/documents/${token}x`)).toBeNull();
  });
});
