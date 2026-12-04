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
export { baleConnector, baleInbound, SECRET_HEADER } from './bale-connector.ts';
export {
  CAPABILITIES,
  capabilityRefusal,
  requireCapability,
  UnsupportedCapabilityError,
  type Capability,
  type CapabilityMatrix,
  type ChannelConnector,
  type Health,
  type OutboundMedia,
  type OutboundText,
  type Sent,
} from './connector.ts';
export { emailConnector, smtpSender, type EmailMail, type MailSender } from './email/connector.ts';
export { checkChannelHealth, HEALTH_CHANGED_EVENT, type HealthDeps } from './health.ts';
export { webhookServer } from './webhook.ts';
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
  type EmailSend,
  type EmailSendDeps,
} from './email/send.ts';
export {
  marketingAllowed,
  unsubscribe,
  UNSUBSCRIBE_PATH,
  unsubscribeToken,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from './email/unsubscribe.ts';
export {
  testConnection,
  TESTABLE_PROVIDERS,
  type ConnectionCheck,
  type ConnectionTest,
  type ConnectionTestResult,
  type TestableProvider,
} from './test-connection.ts';
