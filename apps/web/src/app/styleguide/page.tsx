// Living style guide (T-016, AT-11): fixed sample content only, so it is public and static. The
// browser tests in e2e/ check visual bidi order and accessibility (axe) on this page.
import { fromJalali, t } from '@lavin/i18n';
import { Bidi, Calendar, Table } from '@lavin/ui';

const rows = [{ id: '1', name: 'شرکت آلفا', link: 'https://alpha.example', amount: 1250000 }];
const meeting = {
  id: 'm',
  title: 'Demo با Acme ساعت ۱۰',
  start: fromJalali({ year: 1404, month: 1, day: 15, hour: 10 }),
  end: fromJalali({ year: 1404, month: 1, day: 15, hour: 11 }),
};

function SampleTable() {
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

function SampleCard() {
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

export default function StyleGuide() {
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
    </main>
  );
}
