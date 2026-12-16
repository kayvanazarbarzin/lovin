import { describe, expect, it } from 'vitest';
import { renderRequest, TemplateError, type TemplateRequest } from './template.ts';

const items = [
  { product_id: 'p-1', quantity: '2', name: 'میز & صندلی' },
  { product_id: '{api_key}', quantity: '1.5', name: '<b>' },
];

describe('renderRequest lists (T-553)', () => {
  it('renders a JSON list once per item in place of the whole value', () => {
    const request: TemplateRequest = {
      method: 'POST',
      url: 'https://erp.example.com/p',
      body: { format: 'json', fields: { Customer: '{customer_id}', Items: '{lines}' } },
    };
    const lists = {
      lines: {
        template: {
          format: 'json' as const,
          fields: { P: '{product_id}', Q: '{quantity:number}' },
        },
        items,
      },
    };
    const rendered = renderRequest(request, { customer_id: 'c-9', api_key: 'secret' }, lists);
    expect(JSON.parse(rendered.body?.text ?? '')).toEqual({
      Customer: 'c-9',
      // An item value is never expanded again: `{api_key}` stays text.
      Items: [
        { P: 'p-1', Q: 2 },
        { P: '{api_key}', Q: 1.5 },
      ],
    });
  });

  it('joins XML list items, escaping each value once', () => {
    const request: TemplateRequest = {
      method: 'POST',
      url: 'https://erp.example.com/p',
      body: { format: 'xml', text: '<P><C>{customer_id}</C><L>{lines}</L></P>' },
    };
    const lists = {
      lines: {
        template: { format: 'xml' as const, text: '<I n="{name}">{product_id}</I>' },
        items,
      },
    };
    const rendered = renderRequest(request, { customer_id: 'a&b', api_key: 'secret' }, lists);
    expect(rendered.body?.text).toBe(
      '<P><C>a&amp;b</C><L><I n="میز &amp; صندلی">p-1</I><I n="&lt;b&gt;">{api_key}</I></L></P>',
    );
  });

  it('refuses a list inside a longer JSON text and a list of the other format', () => {
    const json = (value: string): TemplateRequest => ({
      method: 'POST',
      url: 'https://erp.example.com/p',
      body: { format: 'json', fields: { Items: value } },
    });
    const xmlList = { lines: { template: { format: 'xml' as const, text: '<I/>' }, items } };
    expect(() => renderRequest(json('x {lines}'), {}, xmlList)).toThrow(TemplateError);
    expect(() => renderRequest(json('{lines}'), {}, xmlList)).toThrow(TemplateError);
  });
});
