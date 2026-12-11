'use client';
// Steps on a quote or contract page (T-542): the manager's decision on a version waiting for
// approval, and the customer link of an approved version (issued once, shown again while valid).
// While the approval worker is still on a version, the page reads again every 1.5 s.
import { formatDate, type MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  decideDocument,
  sendDocument,
  type DocumentTarget,
} from '../../app/(app)/crm/deals/document-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { Notice, type Message } from './Notice.tsx';

const CODES: Readonly<Record<string, MessageKey>> = {
  DOCUMENT_STATE_CONFLICT: 'crm.document.problem.state',
  DOCUMENT_VERSION_CHANGED: 'crm.problem.stale',
  DOCUMENT_LINK_GONE: 'crm.document.problem.state',
  DOCUMENT_NOT_FOUND: 'common.forbidden',
};

export function SettlingRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 1500);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}

export function Decision({ target }: { target: DocumentTarget }) {
  const t = useT();
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const decide = async (approved: boolean) => {
    setBusy(true);
    const outcome = await decideDocument(target, approved);
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    setMessage({ key: 'crm.document.decided', error: false });
    router.refresh();
  };
  return (
    <section aria-labelledby="decision-title" className="flex flex-col gap-2">
      <h2 id="decision-title" className="font-semibold">
        {t('crm.document.decideTitle')}
      </h2>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void decide(true)}>
          {t('crm.document.approve')}
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void decide(false)}>
          {t('crm.document.reject')}
        </Button>
      </div>
      <Notice message={message} />
    </section>
  );
}

function LinkBox({ link }: { link: { url: string; expires: string } }) {
  const t = useT();
  const locale = useLocale();
  const [copied, setCopied] = useState(false);
  const expires = formatDate(new Date(link.expires), { locale, withTime: true });
  return (
    <div className="flex flex-col gap-2">
      <Input label={t('crm.document.link')} value={link.url} readOnly dir="ltr" />
      <p className="text-xs text-muted">{t('crm.document.linkExpires', { date: expires })}</p>
      <div className="flex items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void navigator.clipboard.writeText(link.url).then(() => setCopied(true))}
        >
          {t('crm.document.copy')}
        </Button>
        {copied ? (
          <span role="status" className="text-sm text-success-600">
            {t('crm.document.copied')}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function CustomerLink({ target, issued }: { target: DocumentTarget; issued: boolean }) {
  const t = useT();
  const router = useRouter();
  const [link, setLink] = useState<{ url: string; expires: string } | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    const outcome = await sendDocument(target);
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    const url = `${window.location.origin}/d/${outcome.value.token}`;
    setLink({ url, expires: outcome.value.expires_at });
    setMessage(null);
    if (!issued) router.refresh();
  };
  return (
    <section aria-labelledby="link-title" className="flex flex-col gap-2">
      <h2 id="link-title" className="font-semibold">
        {t('crm.document.link')}
      </h2>
      <div>
        <Button disabled={busy} onClick={() => void send()}>
          {issued ? t('crm.document.showLink') : t('crm.document.send')}
        </Button>
      </div>
      {link ? <LinkBox link={link} /> : null}
      <Notice message={message} />
    </section>
  );
}
