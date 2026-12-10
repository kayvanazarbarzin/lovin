import { randomUUID } from 'node:crypto';
import {
  context,
  createContextKey,
  type BatchObservableCallback,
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

/** Seconds; the SDK's default buckets are made for milliseconds. */
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

/**
 * One served HTTP request (semantic convention `http.server.request.duration`, T-412). `route` is
 * the route template, never the raw URL, so ids and query values do not become label values.
 */
export function recordHttpRequest(input: {
  method: string;
  route: string;
  status: number;
  seconds: number;
}) {
  metrics
    .getMeter('lavin')
    .createHistogram('http.server.request.duration', {
      unit: 's',
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    })
    .record(input.seconds, {
      'http.request.method': input.method,
      'http.route': input.route,
      'http.response.status_code': input.status,
    });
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

export interface GaugeSpec {
  description: string;
  unit?: string;
}
/** Values per gauge name; each value has bounded labels (names and kinds, never ids or text). */
export type GaugeSamples = Record<string, { value: number; labels?: Record<string, string> }[]>;

/**
 * Observable gauges filled by one async `sample` each time the metric reader collects (T-412).
 * Call after the telemetry SDK started; without it nothing is collected. `stop` unregisters.
 */
export function observeGauges(
  specs: Record<string, GaugeSpec>,
  sample: () => Promise<GaugeSamples>,
) {
  const meter = metrics.getMeter('lavin');
  const gauges = new Map(
    Object.entries(specs).map(([name, spec]) => [name, meter.createObservableGauge(name, spec)]),
  );
  const callback: BatchObservableCallback = async (result) => {
    for (const [name, values] of Object.entries(await sample())) {
      const gauge = gauges.get(name);
      if (gauge) for (const item of values) result.observe(gauge, item.value, item.labels);
    }
  };
  const observables = [...gauges.values()];
  meter.addBatchObservableCallback(callback, observables);
  return { stop: () => meter.removeBatchObservableCallback(callback, observables) };
}
