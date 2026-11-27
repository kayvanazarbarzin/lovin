import { eventEnvelopeSchema } from '@lavin/events';
import { describe, expect, it } from 'vitest';
import { localLock, recordAggregateId, recordIdOf, serviceRules } from './index.ts';

describe('localLock', () => {
  it('runs one task per key at a time, in order, even after a failure', async () => {
    const lock = localLock();
    const order: string[] = [];
    const task = (name: string, fail = false) =>
      lock('crm:lead:1', async () => {
        order.push(`${name}:start`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push(`${name}:end`);
        if (fail) throw new Error(name);
        return name;
      });
    const results = await Promise.allSettled([task('a', true), task('b'), task('c')]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  });
});

describe('recordAggregateId / recordIdOf', () => {
  const tenant = '7d4c2a3e-0b1f-4c8e-9a6d-2f5e8b1c3a90';
  const other = '0f6b8c1e-2d3a-4b5c-8d9e-1a2b3c4d5e6f';

  it('is a stable RFC 9562 UUID that converts back to the Corteza id', () => {
    for (const recordId of ['1', '524385297008230401', String((1n << 62n) - 1n)]) {
      const id = recordAggregateId(tenant, 'lead', recordId);
      expect(id).toBe(recordAggregateId(tenant, 'lead', recordId));
      expect(eventEnvelopeSchema.shape.aggregate_id.safeParse(id).success).toBe(true);
      expect(recordIdOf(tenant, 'lead', id)).toBe(recordId);
      expect(recordIdOf(tenant, 'lead', id.toUpperCase())).toBe(recordId);
    }
  });

  it('does not decode ids of another tenant or entity, or foreign UUIDs', () => {
    const id = recordAggregateId(tenant, 'lead', '524385297008230401');
    expect(recordIdOf(other, 'lead', id)).toBeNull();
    expect(recordIdOf(tenant, 'deal', id)).toBeNull();
    expect(recordIdOf(tenant, 'lead', '7d4c2a3e-0b1f-4c8e-9a6d-2f5e8b1c3a90')).toBeNull();
    expect(recordIdOf(tenant, 'lead', 'not-a-uuid')).toBeNull();
    expect(() => recordAggregateId(tenant, 'lead', String(1n << 62n))).toThrow(/range/);
  });
});

describe('serviceRules', () => {
  it('denies every namespace and allows only the given one', () => {
    const rules = serviceRules('524385297001152513');
    const access = (resource: string, operation: string) =>
      rules.find((rule) => rule.resource.endsWith(resource) && rule.operation === operation)
        ?.access;
    expect(access('namespace/*', 'read')).toBe('deny');
    expect(access('record/*/*/*', 'read')).toBe('deny');
    expect(access('namespace/524385297001152513', 'read')).toBe('allow');
    expect(access('record/524385297001152513/*/*', 'update')).toBe('allow');
    expect(() => serviceRules('1 OR 1')).toThrow(/numeric/);
  });
});
