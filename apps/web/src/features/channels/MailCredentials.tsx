'use client';
// Mail account fields (T-341, T-354): sender, how to sign in (a password per server, or Microsoft
// 365 / Exchange Online by OAuth2 with the Entra app's tenant, client id and secret), SMTP for sending
// and IMAP or POP3 for receiving (POP3 can leave mail on the server). Picking OAuth2 fills in the
// Exchange Online servers. Secrets are write-only: the API never returns them.
import { Input } from '@lavin/ui';
import { useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import {
  DEFAULT_PORT,
  EXCHANGE_ONLINE,
  type Inbound,
  type MailAuth,
  type MailServerKind,
} from './account-model.ts';

export const MAIL_SECRETS = [
  'smtp_password',
  'imap_password',
  'pop3_password',
  'oauth_client_secret',
];

interface ServerProps {
  prefix: MailServerKind;
  auth: MailAuth;
  creating: boolean;
}

interface Picked {
  auth: MailAuth;
  inbound: Inbound;
}

function ServerAddress({ prefix, auth, creating }: ServerProps) {
  const t = useT();
  const preset = auth === 'oauth2' ? EXCHANGE_ONLINE[prefix] : null;
  return (
    <>
      <Input
        name={`${prefix}_host`}
        dir="ltr"
        label={t('channels.admin.form.host')}
        defaultValue={preset?.host}
        required={creating}
      />
      <Input
        name={`${prefix}_port`}
        type="number"
        min={1}
        max={65535}
        dir="ltr"
        label={t('channels.admin.form.port')}
        defaultValue={preset?.port ?? DEFAULT_PORT[prefix]}
      />
    </>
  );
}

function MailServer(props: ServerProps) {
  const t = useT();
  const { prefix, auth, creating } = props;
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="text-sm font-semibold">{t(`channels.admin.form.${prefix}`)}</legend>
      <ServerAddress {...props} />
      <Input
        name={`${prefix}_user`}
        dir="ltr"
        label={t('channels.admin.form.user')}
        required={creating}
      />
      {auth === 'password' ? (
        <Input
          name={`${prefix}_password`}
          type="password"
          autoComplete="new-password"
          label={t('channels.admin.form.password')}
          required={creating}
        />
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name={`${prefix}_secure`}
          defaultChecked={auth === 'oauth2' ? EXCHANGE_ONLINE[prefix].secure : true}
        />
        {t('channels.admin.form.secure')}
      </label>
      {prefix === 'pop3' ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="pop3_leave" />
          {t('channels.admin.form.pop3Leave')}
        </label>
      ) : null}
    </fieldset>
  );
}

function OAuthFields({ creating }: { creating: boolean }) {
  const t = useT();
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="text-sm font-semibold">{t('channels.admin.auth.oauth2')}</legend>
      <Input
        name="oauth_tenant"
        dir="ltr"
        label={t('channels.admin.form.oauthTenant')}
        required={creating}
      />
      <Input
        name="oauth_client_id"
        dir="ltr"
        label={t('channels.admin.form.oauthClientId')}
        required={creating}
      />
      <Input
        name="oauth_client_secret"
        type="password"
        autoComplete="new-password"
        dir="ltr"
        label={t('channels.admin.form.oauthClientSecret')}
        hint={t('channels.admin.form.oauthHint')}
        required={creating}
      />
    </fieldset>
  );
}

function Choices(props: {
  auth: MailAuth;
  inbound: Inbound;
  set: (patch: Partial<Picked>) => void;
}) {
  const t = useT();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <SelectField
        name="auth"
        label={t('channels.admin.form.authMethod')}
        value={props.auth}
        options={(['password', 'oauth2'] as const).map((value) => ({
          value,
          label: t(`channels.admin.auth.${value}`),
        }))}
        onChange={(value) => props.set({ auth: value as MailAuth })}
      />
      <SelectField
        name="inbound"
        label={t('channels.admin.form.inbound')}
        value={props.inbound}
        options={(['imap', 'pop3'] as const).map((value) => ({
          value,
          label: t(`channels.admin.inbound.${value}`),
        }))}
        onChange={(value) => props.set({ inbound: value as Inbound })}
      />
    </div>
  );
}

export function MailCredentials({ creating }: { creating: boolean }) {
  const t = useT();
  const [picked, setPicked] = useState<Picked>({ auth: 'password', inbound: 'imap' });
  const { auth, inbound } = picked;
  const set = (patch: Partial<Picked>) => setPicked({ ...picked, ...patch });
  return (
    <>
      <p className="text-sm text-muted">
        {t(creating ? 'channels.admin.form.mailHint' : 'channels.admin.form.keepHint')}
      </p>
      <Input
        name="from"
        type="email"
        dir="ltr"
        label={t('channels.admin.form.from')}
        required={creating}
      />
      <Choices auth={auth} inbound={inbound} set={set} />
      {auth === 'oauth2' ? <OAuthFields creating={creating} /> : null}
      <MailServer key={`smtp-${auth}`} prefix="smtp" auth={auth} creating={creating} />
      <MailServer key={`${inbound}-${auth}`} prefix={inbound} auth={auth} creating={creating} />
    </>
  );
}
