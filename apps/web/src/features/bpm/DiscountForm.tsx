'use client';

import { useState, useTransition } from 'react';
import { evaluateDecision } from '@lavin/bpmn';
import type { MessageKey, Translate } from '@lavin/i18n';
import { Button, Input, Select } from '@lavin/ui';
import { approveDiscount, saveDiscount } from '../../app/(app)/admin/settings/discounts/actions.ts';
import { settled } from '../../lib/settled.ts';
import { problemKey } from '../../lib/problems.ts';
import { discountPercent, policyTable, routes, type Band } from './discount-policy.ts';
import { GroupSelect, type GroupChoices } from '../crm/GroupSelect.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const routeLabel = (route: string, t: Translate) =>
  t(route === 'none' ? 'discount.direct' : 'discount.manager');
const blank = (): Band => ({ group: '', limit: '', route: '' });
type Groups = GroupChoices;
interface Props {
  initial: Band[];
  groups: Groups;
  canDeploy: boolean;
  pendingId?: string;
}

function RouteSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {t('discount.route')}
      <select
        className="h-10 rounded-control border border-line bg-surface px-3 text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{t('discount.choose')}</option>
        {routes.map((route) => (
          <option key={route} value={route}>
            {routeLabel(route, t)}
          </option>
        ))}
      </select>
    </label>
  );
}

type BandEditor = { bands: Band[]; change: (bands: Band[]) => void; locked: boolean };

interface RowProps {
  band: Band;
  /** The final row has no limit or group: every other discount. */
  final: boolean;
  only: boolean;
  groups: Groups;
  update: (patch: Partial<Band>) => void;
  remove: () => void;
}

function BandRow({ band, final, only, groups, update, remove }: RowProps) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-end gap-3">
      {final ? (
        <span>{t(only ? 'discount.every' : 'discount.remaining')}</span>
      ) : (
        <>
          <GroupSelect
            label={t('discount.group')}
            empty={t('discount.everyone')}
            value={band.group}
            groups={groups}
            onChange={(group) => update({ group })}
          />
          <Input
            label={t('discount.limit')}
            value={band.limit}
            inputMode="decimal"
            onChange={(event) => update({ limit: event.target.value })}
          />
        </>
      )}
      <RouteSelect value={band.route} onChange={(route) => update({ route })} />
      {!final && (
        <Button variant="ghost" onClick={remove}>
          {t('bpm.decisions.removeRule')}
        </Button>
      )}
    </div>
  );
}

function BandFields({ bands, change, locked, groups }: BandEditor & { groups: Groups }) {
  const t = useT();
  const update = (index: number, patch: Partial<Band>) =>
    change(bands.map((band, i) => (i === index ? { ...band, ...patch } : band)));
  return (
    <fieldset disabled={locked} className="grid gap-3">
      {bands.map((band, index) => (
        <BandRow
          key={index}
          band={band}
          final={index + 1 === bands.length}
          only={bands.length === 1}
          groups={groups}
          update={(patch) => update(index, patch)}
          remove={() => change(bands.filter((_, i) => i !== index))}
        />
      ))}
      {bands.length > 1 && (
        <Button
          variant="secondary"
          className="justify-self-start"
          onClick={() => change([...bands.slice(0, -1), blank(), ...bands.slice(-1)])}
        >
          {t('bpm.decisions.addRule')}
        </Button>
      )}
    </fieldset>
  );
}

function RuleType({ bands, change, locked }: BandEditor) {
  const t = useT();
  const locale = useLocale();
  return (
    <Select
      locale={locale}
      label={t('discount.kind')}
      disabled={locked}
      value={bands.length === 1 ? 'single' : 'bands'}
      options={[
        { value: 'single', label: t('discount.every') },
        { value: 'bands', label: t('discount.bands') },
      ]}
      onValueChange={(v) => change(v === 'single' ? bands.slice(-1) : [blank(), ...bands])}
    />
  );
}

function useDiscountActions(bands: Band[], percent: number | null, pendingId?: string) {
  const [message, setMessage] = useState<MessageKey>();
  const [busy, start] = useTransition();
  const run = (submit: boolean) =>
    start(async () => {
      const result = await settled(saveDiscount(bands, percent ?? -1, submit));
      if (typeof result === 'object') return setMessage(problemKey({}, result));
      setMessage(
        result === 'saved'
          ? 'bpm.designer.saved'
          : result === 'requested'
            ? 'bpm.designer.requested'
            : 'bpm.designer.submitFailed',
      );
    });
  const approve = () =>
    start(async () => {
      const approved = await settled(approveDiscount(pendingId ?? ''));
      if (typeof approved === 'object') return setMessage(problemKey({}, approved));
      setMessage(approved ? 'discount.published' : 'discount.approvalFailed');
    });
  return { busy, message, run, approve };
}

function FormButtons({
  pendingId,
  canDeploy,
  disabled,
  run,
  approve,
}: {
  pendingId: string | undefined;
  canDeploy: boolean;
  disabled: boolean;
  run: (submit: boolean) => void;
  approve: () => void;
}) {
  const t = useT();
  return (
    <div className="flex gap-2">
      {pendingId ? (
        canDeploy && (
          <Button disabled={disabled} onClick={approve}>
            {t('discount.approve')}
          </Button>
        )
      ) : (
        <>
          <Button disabled={disabled} onClick={() => run(false)}>
            {t('bpm.designer.saveDraft')}
          </Button>
          {canDeploy && (
            <Button disabled={disabled} onClick={() => run(true)}>
              {t('bpm.designer.submit')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function DiscountForm({ initial, groups, canDeploy, pendingId }: Props) {
  const t = useT();
  const [bands, change] = useState(initial);
  const [sample, setSample] = useState('۱۰');
  const [sampleGroup, setSampleGroup] = useState('');
  const table = policyTable(bands);
  const percent = discountPercent(sample);
  const variables = { discountPercent: percent, customerGroups: sampleGroup ? [sampleGroup] : [] };
  const outcome = table && percent !== null && evaluateDecision(table, variables);
  const { run, approve, busy, message } = useDiscountActions(bands, percent, pendingId);
  return (
    <section className="grid gap-4">
      <RuleType bands={bands} change={change} locked={busy || !!pendingId} />
      <BandFields bands={bands} change={change} locked={busy || !!pendingId} groups={groups} />
      {!table && <p role="alert">{t('discount.invalid')}</p>}
      <Input
        label={t('discount.sample')}
        inputMode="decimal"
        value={sample}
        onChange={(e) => setSample(e.target.value)}
      />
      <GroupSelect
        label={t('discount.sampleGroup')}
        empty={t('discount.everyone')}
        value={sampleGroup}
        groups={groups}
        onChange={setSampleGroup}
      />
      {outcome && <output>{routeLabel(String(outcome.outputs['approver']), t)}</output>}
      <FormButtons
        pendingId={pendingId}
        canDeploy={canDeploy}
        disabled={busy || !outcome}
        run={run}
        approve={approve}
      />
      <p role="status">{message && t(message)}</p>
    </section>
  );
}
