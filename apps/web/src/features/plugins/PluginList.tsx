'use client';
// Installed plugins (T-545, ADR-012 §4): what each one declares, this organization's switch, the
// request waiting for a second admin, and the form that asks to enable one with chosen permissions.
import { formatDate } from '@lavin/i18n';
import { Bidi, Button, ConfirmButton } from '@lavin/ui';
import { useId, useState } from 'react';
import {
  decideEnable,
  disablePlugin,
  requestEnable,
} from '../../app/(app)/admin/plugins/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { ActionStatus, useAction } from '../users/ActionStatus.tsx';
import { ScopeChoices, type ScopeTargets } from '../users/BindingAdder.tsx';
import { SCOPE_LABEL, type BindingScope } from '../users/model.ts';
import { doneMessage, PLUGIN_REFUSALS, type PluginGrant, type PluginView } from './model.ts';

type Run = ReturnType<typeof useAction>['run'];
interface Part {
  plugin: PluginView;
  choices: ScopeTargets;
  busy: boolean;
  run: Run;
}

function useScopeName(choices: ScopeTargets) {
  const t = useT();
  return ({ scope_type, scope_id }: PluginGrant) => {
    if (scope_type === 'tenant') return t('users.scope.tenant');
    const list = scope_type === 'business_unit' ? choices.business_units : choices.teams;
    const name = list.find((item) => item.id === scope_id)?.name ?? scope_id;
    return `${t(SCOPE_LABEL[scope_type])}: ${name}`;
  };
}

function Keys({ keys }: { keys: string[] }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {keys.map((key) => (
        <li key={key} className="rounded-control border border-line px-2 text-sm">
          <Bidi dir="ltr">{key}</Bidi>
        </li>
      ))}
    </ul>
  );
}

function Facts({ plugin }: { plugin: PluginView }) {
  const t = useT();
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="font-medium">{t('plugins.publisher')}</dt>
      <dd>
        <Bidi dir="ltr">{plugin.publisher}</Bidi>
      </dd>
      <dt className="font-medium">{t('plugins.version')}</dt>
      <dd>
        <Bidi dir="ltr">{plugin.version}</Bidi>
      </dd>
      <dt className="font-medium">{t('plugins.license')}</dt>
      <dd>
        <Bidi dir="ltr">{plugin.license}</Bidi>
      </dd>
      <dt className="font-medium">{t('plugins.egress')}</dt>
      <dd>{plugin.egress.length ? <Keys keys={plugin.egress} /> : t('plugins.egressNone')}</dd>
    </dl>
  );
}

function Switch({ plugin, choices, busy, run }: Part) {
  const t = useT();
  const locale = useLocale();
  const scopeName = useScopeName(choices);
  const state = plugin.tenant;
  if (!state?.enabled) return <p className="text-sm font-medium">{t('plugins.state.disabled')}</p>;
  const disable = () =>
    run(
      () => disablePlugin(plugin.id),
      () => 'plugins.done.disabled',
    );
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium text-success-600">
        {t('plugins.state.enabled')} · {scopeName(state)}
      </p>
      <p>
        {t('plugins.approvedVersion')}: <Bidi dir="ltr">{state.plugin_version}</Bidi>
        {state.plugin_version === plugin.version ? null : ` · ${t('plugins.versionChanged')}`}
      </p>
      <p>{t('plugins.granted')}:</p>
      <Keys keys={state.permissions} />
      <ConfirmButton
        locale={locale}
        size="sm"
        className="self-start"
        disabled={busy}
        aria-label={t('plugins.disableNamed', { name: plugin.name })}
        question={t('plugins.disable.question', { name: plugin.name })}
        consequence={t('plugins.disable.consequence')}
        action={t('plugins.disable')}
        onConfirm={disable}
      />
    </div>
  );
}

function PendingRequest(props: Part & { requester: string }) {
  const t = useT();
  const locale = useLocale();
  const scopeName = useScopeName(props.choices);
  const { plugin, busy, run } = props;
  const request = plugin.pending;
  if (!request) return null;
  const decide = (decision: 'approve' | 'reject') =>
    run(() => decideEnable(request.id, decision), doneMessage);
  const when = formatDate(new Date(request.created_at), { withTime: true, locale });
  return (
    <div className="flex flex-col gap-2 rounded-control border border-warning-600 p-3 text-sm">
      <h3>{t('plugins.pending')}</h3>
      <p>
        {scopeName(request)} · {t('plugins.requestedBy')}: <bdi>{props.requester}</bdi> · {when}
      </p>
      <Keys keys={request.permissions} />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={busy}
          aria-label={t('plugins.approveNamed', { name: plugin.name })}
          onClick={() => decide('approve')}
        >
          {t('plugins.approve')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          aria-label={t('plugins.rejectNamed', { name: plugin.name })}
          onClick={() => decide('reject')}
        >
          {t('plugins.reject')}
        </Button>
      </div>
    </div>
  );
}

function PermissionBoxes(props: {
  keys: string[];
  chosen: string[];
  onToggle: (key: string) => void;
}) {
  const id = useId();
  return (
    <ul className="flex flex-col gap-1">
      {props.keys.map((key, index) => (
        <li key={key} className="flex items-center gap-2">
          <input
            id={`${id}-${index}`}
            type="checkbox"
            checked={props.chosen.includes(key)}
            onChange={() => props.onToggle(key)}
          />
          <label htmlFor={`${id}-${index}`}>
            <Bidi dir="ltr">{key}</Bidi>
          </label>
        </li>
      ))}
    </ul>
  );
}

/** Starts from what is granted now, so a change asks only for what differs. */
function EnableForm({ plugin, choices, busy, run }: Part) {
  const t = useT();
  const now = plugin.tenant?.enabled ? plugin.tenant : null;
  const [chosen, setChosen] = useState(() =>
    (now?.permissions ?? []).filter((key) => plugin.permissions.includes(key)),
  );
  const [scope, setScope] = useState<BindingScope>(now?.scope_type ?? 'tenant');
  const [target, setTarget] = useState(now?.scope_id ?? '');
  const ready = chosen.length > 0 && (scope === 'tenant' || target !== '');
  const toggle = (key: string) =>
    setChosen((keys) =>
      keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key],
    );
  const changeScope = (value: BindingScope) => {
    setScope(value);
    setTarget('');
  };
  const grant = {
    permissions: chosen,
    scope_type: scope,
    scope_id: scope === 'tenant' ? null : target,
  };
  const submit = () => run(() => requestEnable(plugin.id, grant), doneMessage);
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line bg-surface p-3">
      <legend className="px-1 text-sm font-semibold">
        {t('plugins.enableTitle', { name: plugin.name })}
      </legend>
      <p className="text-sm">{t('plugins.permissions')}</p>
      <PermissionBoxes keys={plugin.permissions} chosen={chosen} onToggle={toggle} />
      <div className="flex flex-wrap items-end gap-3">
        <ScopeChoices {...{ choices, scope, target }} onScope={changeScope} onTarget={setTarget} />
        <Button type="button" variant="secondary" disabled={busy || !ready} onClick={submit}>
          {t('plugins.enable')}
        </Button>
      </div>
    </fieldset>
  );
}

function PluginCard(props: Part & { requester: string }) {
  const { plugin } = props;
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h2 id={heading}>
        {plugin.name} <Bidi dir="ltr">({plugin.id})</Bidi>
      </h2>
      <Facts plugin={plugin} />
      <Switch {...props} />
      {plugin.pending ? <PendingRequest {...props} /> : <EnableForm {...props} />}
    </section>
  );
}

export function PluginList({
  view,
  names,
}: {
  view: { plugins: PluginView[]; choices: ScopeTargets };
  names: Record<string, string>;
}) {
  const t = useT();
  const { busy, run, message } = useAction(PLUGIN_REFUSALS);
  if (view.plugins.length === 0) return <p className="text-sm text-muted">{t('plugins.none')}</p>;
  return (
    <div className="flex flex-col gap-4">
      {view.plugins.map((plugin) => (
        <PluginCard
          key={plugin.id}
          {...{ plugin, busy, run }}
          choices={view.choices}
          requester={
            names[plugin.pending?.requested_by ?? ''] ?? plugin.pending?.requested_by ?? ''
          }
        />
      ))}
      <ActionStatus message={message} />
    </div>
  );
}
