// One measure across categories (T-330): a horizontal bar per row, growing from the start edge
// (right in Persian), its count at the tip, the whole row a link to the records behind it. A
// single series in the brand hue, so no legend; the numbers are text, never the bar color.
import { formatNumber, type Locale } from '@lavin/i18n';

export interface BarRow {
  key: string;
  label: string;
  value: number;
  href: string;
}

export interface BarListProps {
  title: string;
  rows: BarRow[];
  locale: Locale;
  empty: string;
  testId: string;
}

export function BarList({ title, rows, locale, empty, testId }: BarListProps) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <section aria-label={title} data-testid={testId} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-muted">{empty}</p> : null}
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.key}>
            <a
              href={row.href}
              data-testid="bar-row"
              className="grid grid-cols-[minmax(6rem,10rem)_1fr_auto] items-center gap-3 rounded-control px-2 py-1 text-sm hover:bg-subtle focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className="truncate text-ink">{row.label}</span>
              <span aria-hidden="true" className="h-3">
                <span
                  className="block h-3 rounded-e-[4px] bg-brand-600"
                  style={{ inlineSize: `${(row.value / max) * 100}%` }}
                />
              </span>
              <span className="text-ink tabular-nums">{formatNumber(row.value, locale)}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
