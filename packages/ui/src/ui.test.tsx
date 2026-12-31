// Logic and server-rendered markup. Browser checks (AT-11 visual order, axe) need Playwright,
// which is not approved yet (DECISIONS 2026-11-27).
import { fromJalali } from '@lavin/i18n';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  addMonths,
  Bidi,
  Button,
  Calendar,
  ConfirmButton,
  DataTable,
  eventsOn,
  Input,
  JalaliDatePicker,
  monthGrid,
  parseJalaliInput,
  problemFieldErrors,
  readTaskForm,
  Select,
  Table,
  TaskForm,
  weekDays,
} from './index.ts';

const at = (iso: string) => new Date(iso);

describe('calendar model', () => {
  it('month grid of Farvardin 1404 starts on Saturday and covers every day once', () => {
    const weeks = monthGrid({ year: 1404, month: 1, day: 10 });
    const days = weeks.flat();
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(days[0]?.date).toEqual({ year: 1403, month: 12, day: 25 });
    expect(days[0]?.start.toISOString()).toBe('2025-03-14T20:30:00.000Z');
    expect(days[6]?.date).toEqual({ year: 1404, month: 1, day: 1 });
    expect(days.filter((day) => day.inMonth).map((day) => day.date.day)).toEqual(
      Array.from({ length: 31 }, (_, index) => index + 1),
    );
  });

  it('weeks can start on Monday; month arithmetic clamps the day', () => {
    expect(weekDays({ year: 1404, month: 1, day: 1 }, { weekStart: 'monday' })[0]?.date).toEqual({
      year: 1403,
      month: 12,
      day: 27,
    });
    expect(addMonths({ year: 1404, month: 6, day: 31 }, 1)).toEqual({
      year: 1404,
      month: 7,
      day: 30,
    });
    expect(addMonths({ year: 1404, month: 1, day: 5 }, -1)).toEqual({
      year: 1403,
      month: 12,
      day: 5,
    });
  });

  it('places UTC events on the Tehran day the user sees', () => {
    const [day] = weekDays({ year: 1404, month: 1, day: 1 }).filter((item) => item.date.day === 1);
    if (!day) throw new Error('Nowruz missing');
    const late = {
      id: 'late',
      title: 'late',
      start: at('2025-03-21T20:00:00Z'),
      end: at('2025-03-21T20:29:00Z'),
    };
    const next = {
      id: 'next',
      title: 'next',
      start: at('2025-03-21T20:30:00Z'),
      end: at('2025-03-21T21:00:00Z'),
    };
    expect(eventsOn(day, [next, late]).map((event) => event.id)).toEqual(['late']);
  });

  it('parses Jalali input with Persian or Latin digits and rejects impossible dates', () => {
    expect(parseJalaliInput('۱۴۰۳/۱۲/۳۰')).toEqual({ year: 1403, month: 12, day: 30 });
    expect(parseJalaliInput('1404-1-5')).toEqual({ year: 1404, month: 1, day: 5 });
    expect(parseJalaliInput('1402/12/30')).toBeNull();
    expect(parseJalaliInput('30/12/1403')).toBeNull();
  });
});

describe('primitives (server render)', () => {
  it('Button defaults to type=button with a visible focus style', () => {
    const html = renderToStaticMarkup(<Button>ذخیره</Button>);
    expect(html).toContain('type="button"');
    expect(html).toContain('focus-visible:outline-2');
  });

  it('Input ties label, hint and error to the field', () => {
    const html = renderToStaticMarkup(
      <Input id="email" label="ایمیل" hint="کاری" error="نامعتبر" />,
    );
    expect(html).toContain('for="email"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="email-hint email-error"');
    expect(html).toContain('dir="auto"');
  });

  it('AT-11 markup: mixed Persian, digits and an English link are isolated in table and calendar', () => {
    const rows = [{ id: '1', name: 'شرکت آلفا', link: 'https://alpha.example', amount: 1250000 }];
    const table = renderToStaticMarkup(
      <Table
        caption="سرنخ‌ها"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          { key: 'name', header: 'نام', cell: (row) => row.name },
          { key: 'link', header: 'وب‌سایت', cell: (row) => <Bidi dir="ltr">{row.link}</Bidi> },
          {
            key: 'amount',
            header: 'مبلغ',
            align: 'end',
            cell: (row) => row.amount.toLocaleString('fa-IR'),
          },
        ]}
      />,
    );
    expect(table).toContain('<bdi dir="ltr">https://alpha.example</bdi>');
    expect(table).toContain('۱٬۲۵۰٬۰۰۰');
    expect(table).toContain('text-end');
    const meeting = {
      id: 'm',
      title: 'Demo با Acme ساعت ۱۰',
      start: fromJalali({ year: 1404, month: 1, day: 15, hour: 10 }),
      end: fromJalali({ year: 1404, month: 1, day: 15, hour: 11 }),
    };
    const calendar = renderToStaticMarkup(
      <Calendar
        events={[meeting]}
        anchor={{ year: 1404, month: 1, day: 15 }}
        today={meeting.start}
      />,
    );
    expect(calendar).toContain('dir="rtl"');
    expect(calendar).toContain('فروردین ۱۴۰۴');
    expect(calendar).toContain('<bdi>Demo با Acme ساعت ۱۰</bdi>');
    expect(calendar).toContain('۱۰:۰۰');
    expect(calendar).toContain('aria-current="date"');
  });

  it('date picker shows the stored UTC instant as a Jalali date and posts ISO', () => {
    const value = fromJalali({ year: 1403, month: 1, day: 15 }).toISOString();
    const html = renderToStaticMarkup(<JalaliDatePicker label="تاریخ" name="due" value={value} />);
    expect(html).toContain('value="۱۴۰۳/۰۱/۱۵"');
    expect(html).toContain(`name="due" value="${value}"`);
  });
});

describe('task form', () => {
  const form = {
    properties: {
      channel: { type: 'string' as const, title: 'کانال', enum: ['site', 'bale'] },
      publishOn: { type: 'string' as const, title: 'تاریخ انتشار', format: 'date' as const },
      budget: { type: 'integer' as const, title: 'بودجه' },
      urgent: { type: 'boolean' as const, title: 'فوری' },
      note: { type: 'string' as const, title: 'یادداشت' },
    },
    required: ['channel', 'budget'],
  };

  it('reads typed data from Persian input and reports client errors', () => {
    const ok = readTaskForm(form, { channel: 'bale', budget: '۱۲۰۰', publishOn: '2026-12-01' });
    expect(ok).toEqual({
      data: { channel: 'bale', budget: 1200, publishOn: '2026-12-01', urgent: false },
      errors: {},
    });
    const bad = readTaskForm(form, { budget: '1.5', note: '  ' });
    expect(Object.keys(bad.errors).sort()).toEqual(['budget', 'channel']);
    expect(bad.errors['channel']).toBe('این فیلد الزامی است.');
  });

  it('maps server problem errors to fields and renders RTL labelled fields', () => {
    expect(
      problemFieldErrors([
        { path: 'form_data.budget', message: 'Too small' },
        { path: 'target_column_id', message: 'x' },
      ]),
    ).toEqual({ budget: 'Too small' });
    const html = renderToStaticMarkup(
      <TaskForm form={form} onSubmit={() => undefined} errors={{ budget: 'Too small' }} />,
    );
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('بودجه');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('Too small');
    expect(html).toContain('ثبت و انتقال');
  });
});

describe('drop-down list (T-626)', () => {
  const options = [
    { value: 'site', label: 'وب‌سایت' },
    { value: 'bale', label: 'بله' },
  ];
  const render = (props: object) =>
    renderToStaticMarkup(<Select label="کانال" options={options} {...props} />);

  it("is the browser's own list with its label, name and direction", () => {
    const html = render({ name: 'channel', defaultValue: 'bale' });
    expect(html).toMatch(/<label for="([^"]+)"[^>]*>کانال<\/label><select id="\1" dir="rtl"/u);
    expect(html).toContain('name="channel"');
    expect(html).toContain('<option value="bale" selected="">بله</option>');
    expect(html.match(/<option/gu)).toHaveLength(2);
    expect(render({ value: 'bale', dir: 'ltr', disabled: true })).toMatch(/dir="ltr" disabled=""/u);
  });

  it('a value that is none of the options never looks like the first one', () => {
    const empty = render({ value: '', placeholder: 'انتخاب کنید' });
    expect(empty).toContain(
      '<option value="" disabled="" hidden="" selected="">انتخاب کنید</option>',
    );
    expect(render({ value: 'old' })).toContain(
      '<option value="old" disabled="" hidden="" selected="">',
    );
    expect(render({})).toContain('<option value="" disabled="" hidden="" selected="">');
  });
});

describe('shared interface rules (T-607)', () => {
  it('a code field is not spell-checked and no field invites a password manager', () => {
    const code = renderToStaticMarkup(<Input label="کلید" dir="ltr" />);
    expect(code).toContain('spellCheck="false"');
    expect(code).toContain('autoComplete="off"');
    const phone = renderToStaticMarkup(<Input label="تلفن" autoComplete="tel" />);
    expect(phone).toContain('autoComplete="tel"');
    expect(phone).not.toContain('spellCheck');
  });

  it('a hand-written table scrolls inside its own frame', () => {
    const html = renderToStaticMarkup(<DataTable data-testid="rows" />);
    expect(html).toMatch(
      /^<div class="relative overflow-x-auto[^"]*"><table[^>]*data-testid="rows"/u,
    );
  });

  it('a destructive button opens a dialog and does nothing by itself', () => {
    const html = renderToStaticMarkup(
      <ConfirmButton
        question="حذف شود؟"
        consequence="برنمی‌گردد."
        action="حذف"
        onConfirm={() => undefined}
      />,
    );
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('>حذف</button>');
    expect(html).not.toContain('حذف شود؟');
  });
});
