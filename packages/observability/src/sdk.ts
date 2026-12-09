import { NodeSDK, type NodeSDKConfiguration } from '@opentelemetry/sdk-node';

type TestExport = Pick<Partial<NodeSDKConfiguration>, 'spanProcessors'>;

let sdk: NodeSDK | undefined;
/**
 * Exports traces, metrics and logs over OTLP only when an endpoint is set: `endpoint` (the admin's
 * `ops.telemetry_endpoint`, T-351) or else OTEL_EXPORTER_OTLP_ENDPOINT; core features never
 * depend on it. Integration tests pass their own span processors instead.
 */
export function startTelemetry(
  serviceName: string,
  testExport?: TestExport,
  endpoint?: string | null,
) {
  // The SDK's OTLP exporters read their target from the environment.
  if (endpoint) process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] = endpoint;
  if (sdk || (!testExport && !process.env['OTEL_EXPORTER_OTLP_ENDPOINT'])) return;
  sdk = new NodeSDK({ serviceName, autoDetectResources: false, ...testExport });
  sdk.start();
}

export async function stopTelemetry() {
  await sdk?.shutdown();
  sdk = undefined;
}
