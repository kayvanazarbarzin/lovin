'use client';
// One step of the nurture editor (T-515): its type and the fields that type needs — hours to wait;
// channel, account, subject, text and tracked short link of a send; event, hours and the step
// numbers to go to of a branch. Each step is a labelled group, numbered from 1.
import { Button, Input } from '@lavin/ui';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import { CHANNELS, SIGNALS, STEP_TYPES, type StepRow } from './nurture-model.ts';

export interface StepRowProps {
  index: number;
  row: StepRow;
  accounts: { id: string; display_name: string; provider: string }[];
  set: (key: keyof StepRow, value: string) => void;
  remove: () => void;
}

/** The channel account: a list when the user may see accounts, else its id as text. */
function AccountField({ row, accounts, set }: StepRowProps) {
  const t = useT();
  const options = accounts
    .filter((account) => account.provider === row.channel)
    .map((account) => ({ value: account.id, label: account.display_name }));
  if (!options.length)
    return (
      <Input
        label={t('nurture.step.account')}
        dir="ltr"
        value={row.account_id}
        onChange={(event) => set('account_id', event.target.value)}
      />
    );
  return (
    <SelectField
      label={t('nurture.step.account')}
      value={row.account_id}
      options={[{ value: '', label: t('experiment.field.choose') }, ...options]}
      onChange={(value) => set('account_id', value)}
    />
  );
}

function SendFields(props: StepRowProps) {
  const t = useT();
  const { row, set } = props;
  return (
    <>
      <SelectField
        label={t('nurture.step.channel')}
        value={row.channel}
        options={CHANNELS.map((value) => ({ value, label: value }))}
        onChange={(value) => set('channel', value)}
        dir="ltr"
      />
      <AccountField {...props} />
      <Input
        label={t('nurture.step.subject')}
        dir="auto"
        value={row.subject}
        onChange={(event) => set('subject', event.target.value)}
      />
      <TextAreaField
        label={t('nurture.step.text')}
        value={row.text}
        maxLength={4000}
        onChange={(value) => set('text', value)}
      />
      <Input
        label={t('nurture.step.link')}
        dir="ltr"
        value={row.link_code}
        onChange={(event) => set('link_code', event.target.value)}
      />
    </>
  );
}

function BranchFields({ row, set }: StepRowProps) {
  const t = useT();
  return (
    <>
      <SelectField
        label={t('nurture.step.event')}
        value={row.event}
        options={SIGNALS.map((value) => ({ value, label: t(`nurture.signal.${value}`) }))}
        onChange={(value) => set('event', value)}
      />
      <Input
        label={t('nurture.step.within')}
        inputMode="numeric"
        dir="ltr"
        value={row.hours}
        onChange={(event) => set('hours', event.target.value)}
      />
      <Input
        label={t('nurture.step.then')}
        inputMode="numeric"
        dir="ltr"
        value={row.then}
        onChange={(event) => set('then', event.target.value)}
      />
      <Input
        label={t('nurture.step.else')}
        inputMode="numeric"
        dir="ltr"
        value={row.else}
        onChange={(event) => set('else', event.target.value)}
      />
    </>
  );
}

export function NurtureStepRow(props: StepRowProps) {
  const t = useT();
  const { row, index } = props;
  const id = `nurture-step-${index}`;
  return (
    <fieldset
      className="grid gap-3 rounded-control border border-line bg-surface p-3 md:grid-cols-2"
      aria-labelledby={id}
    >
      <legend id={id} className="text-sm font-semibold">
        {t('nurture.step.number', { n: index + 1 })}
      </legend>
      <SelectField
        label={t('nurture.step.type')}
        value={row.type}
        options={STEP_TYPES.map((value) => ({ value, label: t(`nurture.type.${value}`) }))}
        onChange={(value) => props.set('type', value)}
      />
      {row.type === 'wait' ? (
        <Input
          label={t('nurture.step.hours')}
          inputMode="numeric"
          dir="ltr"
          value={row.hours}
          onChange={(event) => props.set('hours', event.target.value)}
        />
      ) : null}
      {row.type === 'send' ? <SendFields {...props} /> : null}
      {row.type === 'branch' ? <BranchFields {...props} /> : null}
      <div className="md:col-span-2">
        <Button type="button" variant="secondary" onClick={props.remove}>
          {t('nurture.step.remove', { n: index + 1 })}
        </Button>
      </div>
    </fieldset>
  );
}
