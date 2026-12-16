import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import { problemKey } from '../../lib/problems.ts';
import {
  ERP_WRITE_STATUSES,
  failureText,
  blocksNewRequest,
  isStatus,
  statusKey,
  WRITE_PROBLEMS,
  type ErpWrite,
} from './erp-write-model.ts';

const t = translator('fa');

describe('ERP write failures in words', () => {
  it('names the step and the reason of a failed call', () => {
    expect(failureText('proforma_http_500', t)).toBe(
      'ساخت پیش‌فاکتور ناموفق بود: ERP با کد HTTP ۵۰۰ پاسخ داد',
    );
    expect(failureText('login_unreachable', t)).toBe('ورود به ERP ناموفق بود: ERP پاسخ نداد');
    expect(failureText('customer_no_id', t)).toBe(
      'ساخت مشتری ناموفق بود: ERP شناسهٔ رکورد ساخته‌شده را برنگرداند',
    );
    expect(failureText('customer_http_422_bad_phone', t)).toContain('۴۲۲');
    expect(failureText('proforma_something_new', t)).toBe(
      'ساخت پیش‌فاکتور ناموفق بود: پاسخ قابل خواندن نبود',
    );
  });

  it('explains the setup failures and anything unknown', () => {
    expect(failureText('feature_off', t)).toBe('اتصال یا ارسال به ERP هنگام ارسال خاموش بود.');
    expect(failureText('write_not_defined', t)).toContain('اتصال به ERP');
    expect(failureText('proforma_not_defined', t)).toContain('اتصال به ERP');
    expect(failureText('failed', t)).toBe('ارسال به دلیل نامعلومی انجام نشد.');
  });
});

describe('ERP write states and problems', () => {
  it('knows the states; only a rejected or failed request lets the deal be asked again', () => {
    expect(isStatus('sent')).toBe(true);
    expect(isStatus('deleted')).toBe(false);
    expect(t(statusKey('pending'))).toBe('در انتظار تأیید');
    const blocks = ERP_WRITE_STATUSES.filter((status) => blocksNewRequest({ status } as ErpWrite));
    expect(blocks).toEqual(['pending', 'approved', 'sending', 'sent']);
  });

  it('maps the API refusals to their own text', () => {
    expect(t(problemKey(WRITE_PROBLEMS, { status: 403, code: 'SELF_APPROVAL' }))).toBe(
      'درخواستی را که خودتان ثبت کرده‌اید نمی‌توانید تأیید یا رد کنید.',
    );
    expect(problemKey(WRITE_PROBLEMS, { status: 409, code: 'DEAL_NOT_WON' })).toBe(
      'erpWrite.problem.notWon',
    );
    expect(problemKey(WRITE_PROBLEMS, { status: 403, code: 'AUTHZ_DENIED' })).toBe(
      'common.forbidden',
    );
  });
});
