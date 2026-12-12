'use client';
// Supervisor page (T-520, T-521): each queue's waiting callers and members as the PBX last reported
// them, and the team's live calls with listen / whisper / barge. The API decides who may monitor
// which call; the page shows the refusal it gets.
import { formatDate, formatNumber } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { startMonitor } from '../../app/(app)/cti/supervisor/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  memberNames,
  MONITOR_MODES,
  type ActiveCall,
  type CallQueue,
  type MonitorMode,
} from './supervisor-model.ts';

const PROBLEMS = {
  CALL_NOT_ACTIVE: 'cti.supervisor.problem.ended',
  NO_EXTENSION: 'cti.supervisor.problem.noExtension',
} as const;

const HEADERS = [
  'cti.supervisor.queue',
  'cti.supervisor.skill',
  'cti.supervisor.waiting',
  'cti.supervisor.members',
  'cti.supervisor.sync',
] as const;

function QueueTable({ queues }: { queues: CallQueue[] }) {
  const t = useT();
  const locale = useLocale();
  if (queues.length === 0) return <p>{t('cti.supervisor.noQueues')}</p>;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('cti.supervisor.queues')}</caption>
      <thead>
        <tr>
          {HEADERS.map((key) => (
            <th key={key} scope="col" className="text-start">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {queues.map((queue) => (
          <tr key={queue.id} className="border-t border-line">
            <td>
              <bdi>{queue.name}</bdi>
            </td>
            <td>
              <bdi>{queue.skill}</bdi>
            </td>
            <td>{queue.waiting === null ? '—' : formatNumber(queue.waiting, locale)}</td>
            <td>
              <bdi>{memberNames(queue) || '—'}</bdi>
            </td>
            <td>{t(`cti.supervisor.syncStatus.${queue.sync_status}`)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CallRow(props: {
  call: ActiveCall;
  onMonitor: (mode: MonitorMode) => void;
  busy: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const { call } = props;
  const since = formatDate(new Date(call.answered_at ?? call.started_at), {
    locale,
    withTime: true,
  });
  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-line py-2">
      <span>
        {t('cti.supervisor.callOf', { agent: call.agent_name, extension: call.extension, since })}
      </span>
      <span
        className="flex gap-2"
        role="group"
        aria-label={t('cti.supervisor.actions', { agent: call.agent_name })}
      >
        {MONITOR_MODES.map((mode) => (
          <Button
            key={mode}
            variant="secondary"
            disabled={props.busy}
            onClick={() => props.onMonitor(mode)}
          >
            {t(`cti.supervisor.mode.${mode}`)}
          </Button>
        ))}
      </span>
    </li>
  );
}

function useMonitor() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const monitor = async (call: ActiveCall, mode: MonitorMode) => {
    setBusy(true);
    setNotice('');
    const outcome = await startMonitor(call.id, mode);
    setBusy(false);
    const label = t(`cti.supervisor.mode.${mode}`);
    setNotice(
      outcome.ok
        ? t('cti.supervisor.started', { mode: label, agent: call.agent_name })
        : t(problemKey(PROBLEMS, outcome)),
    );
  };
  return { busy, notice, monitor };
}

function CallsSection({ calls }: { calls: ActiveCall[] }) {
  const t = useT();
  const { busy, notice, monitor } = useMonitor();
  return (
    <section aria-labelledby="calls" className="flex flex-col gap-2">
      <h2 id="calls" className="text-lg font-semibold">
        {t('cti.supervisor.calls')}
      </h2>
      {calls.length === 0 ? (
        <p>{t('cti.supervisor.noCalls')}</p>
      ) : (
        <ul>
          {calls.map((call) => (
            <CallRow
              key={call.id}
              call={call}
              busy={busy}
              onMonitor={(mode) => void monitor(call, mode)}
            />
          ))}
        </ul>
      )}
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </section>
  );
}

export function SupervisorView(props: { calls: ActiveCall[]; queues: CallQueue[] | null }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-6">
      {props.queues ? (
        <section aria-labelledby="queues" className="flex flex-col gap-2">
          <h2 id="queues" className="text-lg font-semibold">
            {t('cti.supervisor.queues')}
          </h2>
          <QueueTable queues={props.queues} />
        </section>
      ) : null}
      <CallsSection calls={props.calls} />
    </div>
  );
}
