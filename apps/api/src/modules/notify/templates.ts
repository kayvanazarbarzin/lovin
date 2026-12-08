// Notification templates → i18n keys (Persian default). Same text for in-app, email and Bale.
import { t, type MessageKey } from '@lavin/i18n';

const TEMPLATES = {
  'case.escalated': {
    subject: 'notification.case.escalated.subject',
    text: 'notification.case.escalated.text',
  },
  'content.mentioned': {
    subject: 'notification.content.mentioned.subject',
    text: 'notification.content.mentioned.text',
  },
  'task.mentioned': {
    subject: 'notification.task.mentioned.subject',
    text: 'notification.task.mentioned.text',
  },
} satisfies Record<string, { subject: MessageKey; text: MessageKey }>;

export type TemplateName = keyof typeof TEMPLATES;
export const TEMPLATE_NAMES = Object.keys(TEMPLATES) as [TemplateName, ...TemplateName[]];

export function renderNotification(template: string, params: Record<string, string>) {
  const keys = TEMPLATES[template as TemplateName];
  if (!keys) return { subject: template, text: template };
  return { subject: t(keys.subject, params), text: t(keys.text, params) };
}
