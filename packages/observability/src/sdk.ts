import { NodeSDK, type NodeSDKConfiguration } from '@opentelemetry/sdk-node';

type TestExport = Pick<Partial<NodeSDKConfiguration>, 'spanProcessors'>;

let sdk: NodeSDK | undefined;
/**
 * Exports traces, metrics and logs over OTLP only when OTEL_EXPORTER_OTLP_ENDPOINT is set; core
 * features never depend on it. Integration tests pass their own span processors instead.
 */
export function startTelemetry(serviceName: string, testExport?: TestExport) {
  if (sdk || (!testExport && !process.env['OTEL_EXPORTER_OTLP_ENDPOINT'])) return;
  sdk = new NodeSDK({ serviceName, autoDetectResources: false, ...testExport });
  sdk.start();
}

export async function stopTelemetry() {
  await sdk?.shutdown();
  sdk = undefined;
}
