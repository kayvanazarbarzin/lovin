export { BALE_API, baleApi, BaleError, type BaleApi } from './bale.ts';
export {
  BaleAccountError,
  baleSendHandler,
  baleSendSchema,
  sendBale,
  type BaleSend,
  type BaleSendDeps,
} from './bale-send.ts';
export { receiveUpdate, updateSchema, type ChannelAccount, type Update } from './inbound.ts';
export { sendText, type SendText } from './outbound.ts';
export { SECRET_HEADER, webhookServer } from './webhook.ts';
export {
  EmailAccountError,
  emailSettingsSchema,
  loadEmailAccount,
  normalizeAddress,
  type EmailAccount,
  type EmailSettings,
} from './email/account.ts';
export { MAX_MAIL_BYTES, pollMailbox } from './email/receive.ts';
export {
  emailSendHandler,
  emailSendSchema,
  SEND_REQUESTED_EVENT,
  sendEmail,
  smtpSender,
  type EmailMail,
  type EmailSend,
  type EmailSendDeps,
  type MailSender,
} from './email/send.ts';
export {
  marketingAllowed,
  unsubscribe,
  UNSUBSCRIBE_PATH,
  unsubscribeToken,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from './email/unsubscribe.ts';
