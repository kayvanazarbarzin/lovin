// SMS-specific answer helpers (T-531). Request rendering and answer paths moved to `@lavin/http`
// at their third use (T-509) and are re-exported here unchanged.
import { nationalIranPhone } from '@lavin/i18n';
import type { SmsHttpTemplate } from '@lavin/settings';

export {
  renderRequest,
  TemplateError,
  textAt,
  valueAt,
  type RenderedRequest,
  type Values,
} from '@lavin/http';

/** An E.164 Iranian number (`+98…`) in the form the panel expects. */
export function recipientFor(e164: string, format: SmsHttpTemplate['recipient_format']): string {
  if (format === 'e164') return e164;
  if (format === 'international') return e164.replace(/^\+/, '');
  return nationalIranPhone(e164);
}

/** Unix seconds of an answer date: seconds or milliseconds, or ISO text; text without a zone is
 * Iran time (+03:30, no daylight saving since 2022). */
export function unixSeconds(value: unknown, now = Date.now()): number {
  if (typeof value === 'number' && Number.isFinite(value))
    return Math.floor(value > 1e12 ? value / 1000 : value);
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    if (/^\d+$/.test(text)) return unixSeconds(Number(text), now);
    const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text.replace(' ', 'T')}+03:30`;
    const parsed = Date.parse(zoned);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return Math.floor(now / 1000);
}
