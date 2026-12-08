// Living style guide (T-016, AT-11): fixed sample content only, so it is public and static. The
// browser tests in e2e/ check visual bidi order and accessibility (axe) on this page.
import { fromJalali } from '@lavin/i18n';
import { Bidi, Calendar, Table } from '@lavin/ui';
import { SettingEditor } from '../../features/settings/SettingEditor.tsx';
import { SettingHistory } from '../../features/settings/SettingHistory.tsx';
import type { Setting, SettingVersion } from '../../features/settings/value.ts';
import { SampleTaskForm } from '../../features/tasks/SampleTaskForm.tsx';
import { getT } from '../../lib/locale.ts';

const rows = [{ id: '1', name: 'شرکت آلفا', link: 'https://alpha.example', amount: 1250000 }];
const meeting = {
  id: 'm',
  title: 'Demo با Acme ساعت ۱۰',
  start: fromJalali({ year: 1404, month: 1, day: 15, hour: 10 }),
  end: fromJalali({ year: 1404, month: 1, day: 15, hour: 11 }),
};

async function SampleTable() {
  const t = await getT();
  return (
    <section data-testid="table">
      <Table
        caption={t('styleguide.table.caption')}
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          { key: 'name', header: t('styleguide.table.name'), cell: (row) => row.name },
          {
            key: 'link',
            header: t('styleguide.table.website'),
            cell: (row) => (
              <Bidi dir="ltr">
                <a className="text-brand-700 underline" href={row.link}>
                  {row.link}
                </a>
              </Bidi>
            ),
          },
          {
            key: 'amount',
            header: t('styleguide.table.amount'),
            align: 'end',
            cell: (row) => row.amount.toLocaleString('fa-IR'),
          },
        ]}
      />
    </section>
  );
}

async function SampleCard() {
  const t = await getT();
  return (
    <article
      data-testid="card"
      className="rounded-control border border-line bg-surface p-6"
      aria-labelledby="card-title"
    >
      <h2 id="card-title" className="font-semibold">
        {t('styleguide.card.title')}
      </h2>
      <p className="mt-2">
        سفارش ۱۲۳ از{' '}
        <Bidi dir="ltr">
          <a className="text-brand-700 underline" href="https://docs.example">
            Lavin Docs
          </a>
        </Bidi>{' '}
        ثبت شد.
      </p>
    </article>
  );
}

const setting: Setting = {
  key: 'channels.bale_api_url',
  label_fa: 'نشانی API بله',
  value_type: 'url',
  value: 'https://tapi.bale.ai',
  version: 3,
  sensitivity: 'critical',
  requires_restart: false,
  has_test: true,
};
const history: SettingVersion[] = [
  { version: 4, status: 'pending_approval', value: 'https://bale.example', activated_at: null },
  {
    version: 3,
    status: 'active',
    value: 'https://tapi.bale.ai',
    activated_at: '2025-03-21T06:30:00Z',
  },
  { version: 2, status: 'failed', value: 'https://unreachable.test', activated_at: null },
  {
    version: 1,
    status: 'superseded',
    value: 'https://old.example',
    activated_at: '2025-03-20T06:30:00Z',
  },
].map((entry) => ({
  ...entry,
  status: entry.status as SettingVersion['status'],
  actor_id: '00000000-0000-4000-8000-000000000001',
  approved_by: null,
  created_at: '2025-03-20T06:00:00Z',
}));

/** Admin settings editor and history with sample data (actions need a session and fail here). */
function SampleSetting() {
  return (
    <section data-testid="setting" aria-label={setting.label_fa} className="flex flex-col gap-4">
      <SettingEditor setting={setting} canChange />
      <SettingHistory settingKey={setting.key} entries={history} canChange canApprove />
    </section>
  );
}

export default async function StyleGuide() {
  const t = await getT();
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 p-8">
      <h1 className="text-xl font-semibold">{t('styleguide.title')}</h1>
      <p className="text-muted">{t('styleguide.intro')}</p>
      <SampleTable />
      <SampleCard />
      <section data-testid="calendar" aria-label={t('styleguide.calendar.title')}>
        <Calendar
          events={[meeting]}
          anchor={{ year: 1404, month: 1, day: 15 }}
          today={meeting.start}
        />
      </section>
      <SampleSetting />
      <section
        data-testid="task-form"
        aria-label={t('styleguide.taskForm.title')}
        className="rounded-control border border-line bg-surface p-6"
      >
        <SampleTaskForm />
      </section>
    </main>
  );
}
