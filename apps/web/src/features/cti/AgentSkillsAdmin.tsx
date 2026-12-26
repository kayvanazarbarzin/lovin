'use client';
// Agents on the call-center admin page (T-582): people mapped to an extension, each with a skill
// editor (skill + level 1–5). Saving replaces the agent's skills; the gateway then re-applies the
// members of every queue whose skill changed.
import { formatNumber } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useEffect, useId, useState, useTransition } from 'react';
import { loadSkills, saveSkills } from '../../app/(app)/admin/cti/queues/actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { lostProblem } from '../../lib/problems.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { FormNotice, type Notice } from './FormNotice.tsx';
import { checkSkills, LEVELS, MAX_SKILLS, type Agent, type SkillRow } from './queue-admin-model.ts';

export interface NamedAgent extends Agent {
  name: string;
}

function SkillLine(props: {
  row: SkillRow;
  onChange: (row: SkillRow) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const levels = LEVELS.map((level) => ({
    value: String(level),
    label: formatNumber(level, locale),
  }));
  return (
    <li className="flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-medium">
          {t('cti.queues.skills.skill')}
        </label>
        <input
          id={id}
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          className="h-10 w-48 rounded-control border border-line bg-surface px-3 font-mono text-sm"
          value={props.row.skill}
          onChange={(event) => props.onChange({ ...props.row, skill: event.target.value })}
        />
      </div>
      <SelectField
        label={t('cti.queues.skills.level')}
        value={String(props.row.level)}
        options={levels}
        onChange={(value) => props.onChange({ ...props.row, level: Number(value) })}
      />
      <Button type="button" variant="ghost" onClick={props.onRemove}>
        {t('cti.queues.skills.remove', { skill: props.row.skill || '—' })}
      </Button>
    </li>
  );
}

function useSkills(userId: string) {
  const [rows, setRows] = useState<SkillRow[] | null | 'error'>(null);
  useEffect(() => {
    let current = true;
    void answerOr(loadSkills(userId), () => null).then((found) => {
      if (current) setRows(found ?? 'error');
    });
    return () => {
      current = false;
    };
  }, [userId]);
  return rows;
}

function useSkillSave(agent: NamedAgent, onSaved: (rows: SkillRow[]) => void) {
  const t = useT();
  const [notice, setNotice] = useState<Notice>(null);
  const [pending, startTransition] = useTransition();
  const save = (rows: SkillRow[]) => {
    const checked = checkSkills(rows);
    if (!checked.ok) return setNotice({ kind: 'alert', key: checked.problem });
    startTransition(async () => {
      const outcome = await answerOr(saveSkills(agent.userId, checked.value.skills), lostProblem);
      if (!outcome.ok) return setNotice({ kind: 'alert', key: outcome.problem });
      onSaved(checked.value.skills);
      setNotice({ kind: 'status', text: t('cti.queues.skills.saved', { name: agent.name }) });
    });
  };
  return { notice, pending, save };
}

function SkillRows({ agent, initial }: { agent: NamedAgent; initial: SkillRow[] }) {
  const t = useT();
  const [rows, setRows] = useState(initial);
  const { notice, pending, save } = useSkillSave(agent, setRows);
  const change = (index: number, row: SkillRow) =>
    setRows(rows.map((item, at) => (at === index ? row : item)));
  return (
    <>
      {rows.length === 0 ? <p className="text-sm">{t('cti.queues.skills.none')}</p> : null}
      <ul className="flex flex-col gap-2">
        {rows.map((row, index) => (
          <SkillLine
            key={index}
            row={row}
            onChange={(next) => change(index, next)}
            onRemove={() => setRows(rows.filter((_, at) => at !== index))}
          />
        ))}
      </ul>
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="secondary"
          disabled={rows.length >= MAX_SKILLS}
          onClick={() => setRows([...rows, { skill: '', level: 3 }])}
        >
          {t('cti.queues.skills.add')}
        </Button>
        <Button type="button" disabled={pending} onClick={() => save(rows)}>
          {t('cti.queues.skills.save')}
        </Button>
      </div>
      <FormNotice notice={notice} />
    </>
  );
}

function SkillEditor({ agent }: { agent: NamedAgent }) {
  const t = useT();
  const rows = useSkills(agent.userId);
  if (rows === null) return <p aria-live="polite">{t('cti.queues.skills.loading')}</p>;
  if (rows === 'error') return <p role="alert">{t('common.error')}</p>;
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line bg-surface p-3">
      <legend className="px-1 text-sm font-semibold">
        {t('cti.queues.skills.legend', { name: agent.name })}
      </legend>
      <p className="text-xs text-muted">{t('cti.queues.skills.levelHint')}</p>
      <SkillRows agent={agent} initial={rows} />
    </fieldset>
  );
}

function AgentItem({ agent }: { agent: NamedAgent }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col gap-2 border-b border-line py-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">
          <bdi>{agent.name}</bdi>
        </span>
        <span className="text-sm text-muted">
          {t('cti.queues.agents.extensions', { extensions: agent.extensions.join('، ') })}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {t('cti.queues.agents.open', { name: agent.name })}
        </Button>
      </div>
      {open ? <SkillEditor agent={agent} /> : null}
    </li>
  );
}

export function AgentSkillsAdmin({ agents }: { agents: NamedAgent[] }) {
  const t = useT();
  return (
    <section aria-labelledby="agents" className="flex flex-col gap-2">
      <h2 id="agents">{t('cti.queues.agents')}</h2>
      <p className="text-sm text-muted">{t('cti.queues.agents.intro')}</p>
      {agents.length === 0 ? (
        <p>{t('cti.queues.agents.empty')}</p>
      ) : (
        <ul className="flex flex-col">
          {agents.map((agent) => (
            <AgentItem key={agent.userId} agent={agent} />
          ))}
        </ul>
      )}
    </section>
  );
}
