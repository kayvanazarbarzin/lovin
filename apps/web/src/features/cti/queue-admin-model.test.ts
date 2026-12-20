import { describe, expect, it } from 'vitest';
import { agentsOf, checkSkills, queueBody } from './queue-admin-model.ts';

const CONNECTION = '0b6f6a52-6b0f-4a51-9d5e-6f2d1c7b8a90';

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

describe('checkSkills', () => {
  it('turns rows into the API body, dropping blank rows and normalising the name', () => {
    const rows = [
      { skill: ' Billing ', level: 4 },
      { skill: '', level: 1 },
      { skill: 'sales.vip', level: 2 },
    ];
    expect(checkSkills(rows)).toEqual({
      ok: true,
      value: {
        skills: [
          { skill: 'billing', level: 4 },
          { skill: 'sales.vip', level: 2 },
        ],
      },
    });
  });

  it('names the fault: pattern, level, duplicate, too many', () => {
    const problem = (rows: { skill: string; level: number }[]) => {
      const result = checkSkills(rows);
      return result.ok ? null : result.problem;
    };
    expect(problem([{ skill: 'پشتیبانی', level: 3 }])).toBe('cti.queues.problem.skill');
    expect(problem([{ skill: 'billing', level: 6 }])).toBe('cti.queues.problem.level');
    expect(problem([{ skill: 'billing', level: 0 }])).toBe('cti.queues.problem.level');
    expect(
      problem([
        { skill: 'billing', level: 3 },
        { skill: 'BILLING', level: 1 },
      ]),
    ).toBe('cti.queues.problem.duplicate');
    const many = Array.from({ length: 21 }, (_, index) => ({ skill: `s${index}`, level: 1 }));
    expect(problem(many)).toBe('cti.queues.problem.tooMany');
  });
});

describe('queueBody', () => {
  it('builds the queue body', () => {
    expect(queueBody(form({ connection: CONNECTION, name: 'support', skill: 'Billing' }))).toEqual({
      ok: true,
      value: { connection_id: CONNECTION, name: 'support', skill: 'billing' },
    });
  });

  it('refuses a missing connection, a bad queue name or skill', () => {
    const problem = (values: Record<string, string>) => {
      const result = queueBody(form(values));
      return result.ok ? null : result.problem;
    };
    expect(problem({ connection: '', name: 'support', skill: 'billing' })).toBe(
      'cti.queues.problem.connection',
    );
    expect(problem({ connection: CONNECTION, name: 'صف پشتیبانی', skill: 'billing' })).toBe(
      'cti.queues.problem.name',
    );
    expect(problem({ connection: CONNECTION, name: 'support', skill: '' })).toBe(
      'cti.queues.problem.skill',
    );
  });
});

describe('agentsOf', () => {
  it('lists each mapped person once with their extensions, in extension order', () => {
    const agents = agentsOf([
      { extension: '102', user_id: 'b' },
      { extension: '101', user_id: 'a' },
      { extension: '201', user_id: 'b' },
      { extension: '101', user_id: 'a' },
    ]);
    expect(agents).toEqual([
      { userId: 'a', extensions: ['101'] },
      { userId: 'b', extensions: ['102', '201'] },
    ]);
  });
});
