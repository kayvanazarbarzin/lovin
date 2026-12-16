import { valueAt } from '@lavin/http';
import { describe, expect, it } from 'vitest';
import { parseXml } from './xml.ts';

const soap = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <GetInvoicesResponse xmlns="http://rahkaran.example/sales">
      <Invoices>
        <Invoice Id="17"><Number>1405-17</Number><State>Paid</State></Invoice>
        <Invoice Id="18"><Number><![CDATA[1405-18]]></Number><State>Open</State></Invoice>
      </Invoices>
    </GetInvoicesResponse>
  </s:Body>
</s:Envelope>`;

describe('parseXml', () => {
  it('reads a SOAP answer by local names, attributes and repeated elements', () => {
    const parsed = parseXml(soap);
    const invoices = valueAt(parsed, 'Envelope.Body.GetInvoicesResponse.Invoices.Invoice');
    expect(invoices).toEqual([
      { Id: '17', Number: '1405-17', State: 'Paid' },
      { Id: '18', Number: '1405-18', State: 'Open' },
    ]);
  });

  it('keeps a single child as an element and Persian text as it is', () => {
    const parsed = parseXml('<Items><Item><Name>پیچ ۱۰</Name></Item></Items>');
    expect(valueAt(parsed, 'Items.Item.Name')).toBe('پیچ ۱۰');
  });

  it('returns null for malformed XML and never loads an external entity', () => {
    expect(parseXml('<a><b></a>')).toBeNull();
    expect(parseXml('not xml')).toBeNull();
    const external = '<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]><a>&e;</a>';
    expect(JSON.stringify(parseXml(external) ?? '')).not.toContain('root:');
  });
});
