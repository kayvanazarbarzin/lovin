// Where a PBX connection test runs (T-219). 'gateway' (default): the cti-gateway, the only process on
// the phone network (ADR-005 §CTI 7). 'api': the API connects to AMI itself, which works only when
// the API host is allowed on the phone VLAN; an owner-requested option for such deployments.
export const CONNECTION_TEST_MODE_KEY = 'cti.connection_test_mode';
export const CONNECTION_TEST_MODES = ['gateway', 'api'] as const;
export type ConnectionTestMode = (typeof CONNECTION_TEST_MODES)[number];
