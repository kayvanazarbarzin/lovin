import { randomUUID } from 'node:crypto';
import {
  context,
  createContextKey,
  logs,
  metrics,
  propagation,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';

const key = createContextKey('lavin.correlation_id');
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export function correlationId(value?: string | null) {
  return value && uuid.test(value) ? value : randomUUID();
}
type Stage = 'web.api' | 'api.request' | 'db.transaction' | 'outbox.write' | 'consumer.process';

/** Only bounded stage names and validated correlation IDs enter telemetry. */
export function operation(stage: Stage, id?: string, traceparent?: string) {
  const active = context.active();
  const parent = traceparent ? propagation.extract(active, { traceparent }) : active;
  const correlation = correlationId(id ?? String(parent.getValue(key) ?? ''));
  const attributes = { 'lavin.correlation_id': correlation };
  const span = trace.getTracer('lavin').startSpan(stage, { attributes }, parent);
  const scope = trace.setSpan(parent.setValue(key, correlation), span);
  return {
    run: <T>(work: () => T) => context.with(scope, work),
    end(failed = false) {
      if (failed) span.setStatus({ code: SpanStatusCode.ERROR });
      const outcome = failed ? 'error' : 'ok';
      metrics.getMeter('lavin').createCounter('lavin.operations').add(1, { stage, outcome });
      logs
        .getLogger('lavin')
        .emit({ context: scope, body: stage, attributes: { ...attributes, outcome } });
      span.end();
    },
  };
}

export async function observed<T>(stage: Stage, id: string | undefined, work: () => Promise<T>) {
  const measurement = operation(stage, id);
  try {
    const result = await measurement.run(work);
    measurement.end();
    return result;
  } catch (error) {
    measurement.end(true);
    throw error;
  }
}

export function traceHeaders(): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier;
}
