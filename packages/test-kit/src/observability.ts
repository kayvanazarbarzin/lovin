// The observability stack of profile obs for the alert integration tests (T-412), with the same
// pinned images and the repo's own files: Prometheus with infra/compose/otel/prometheus.yml and the
// Lavin alert rules, Alertmanager with infra/compose/alertmanager/alertmanager.yml (its webhook
// pointed at this test process), Perses with the provisioned dashboards, and a Collector that keeps
// only the metrics pipeline (traces and logs need Jaeger and VictoriaLogs, not under test here).
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { freePort, startOnFreePorts } from './docker.ts';

const COMPOSE_DIR = resolve(import.meta.dirname, '../../../infra/compose');
const COLLECTOR_IMAGE =
  'otel/opentelemetry-collector-contrib:0.166.0@sha256:3e18fe04181de50bdd72e23ad4a4d6214b54351e63d496f1c58127cc4541ad7f';
const PROMETHEUS_IMAGE =
  'prom/prometheus:v3.16.0@sha256:e04987641b57704f408e31f6373ba4138ecf27cb4a165d24aabb6c38fddd0f06';
const ALERTMANAGER_IMAGE =
  'prom/alertmanager:v0.35.1@sha256:4e3d029e69c7f61dd53a2b31a3dc427a2b81736cffca185c0854075e07969e36';
const PERSES_IMAGE =
  'persesdev/perses:v0.55.1@sha256:292605f009770f07aa17217e70f877fabbc74858d0af9054d395064e1c411c06';
/** The webhook URL in the repo's alertmanager.yml (the worker on the development host). */
const REPO_WEBHOOK = 'http://host.docker.internal:3002/alerts';

const COLLECTOR_CONFIG = `receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  prometheus:
    endpoint: 0.0.0.0:8889
service:
  pipelines:
    metrics:
      receivers: [otlp]
      exporters: [prometheus]
`;

export interface ObservabilityOptions {
  /** Where Alertmanager posts, e.g. `http://host.docker.internal:<port>/alerts`. */
  webhookUrl: string;
  /** The bearer token Alertmanager sends (the compose secret `alert_webhook_token`). */
  token: string;
  perses?: boolean;
}

export interface StartedObservability {
  /** For OTEL_EXPORTER_OTLP_ENDPOINT of the process under test. */
  otlpEndpoint: string;
  prometheusUrl: string;
  alertmanagerUrl: string;
  persesUrl: string | null;
  stop(): Promise<void>;
}

async function collector(network: StartedNetwork) {
  return startOnFreePorts(async () =>
    new GenericContainer(COLLECTOR_IMAGE)
      .withNetwork(network)
      .withNetworkAliases('otel-collector')
      .withCopyContentToContainer([{ content: COLLECTOR_CONFIG, target: '/etc/otelcol/test.yaml' }])
      .withCommand(['--config=/etc/otelcol/test.yaml'])
      .withExposedPorts({ container: 4318, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Everything is ready/))
      .start(),
  );
}

async function prometheus(network: StartedNetwork) {
  return startOnFreePorts(async () =>
    new GenericContainer(PROMETHEUS_IMAGE)
      .withNetwork(network)
      .withNetworkAliases('prometheus')
      .withCopyFilesToContainer([
        {
          source: resolve(COMPOSE_DIR, 'otel/prometheus.yml'),
          target: '/etc/prometheus/prometheus.yml',
        },
      ])
      .withCopyDirectoriesToContainer([
        { source: resolve(COMPOSE_DIR, 'otel/rules'), target: '/etc/prometheus/rules' },
      ])
      .withExposedPorts({ container: 9090, host: await freePort() })
      .withWaitStrategy(Wait.forHttp('/-/ready', 9090))
      .start(),
  );
}

async function alertmanager(network: StartedNetwork, options: ObservabilityOptions) {
  const repoConfig = await readFile(resolve(COMPOSE_DIR, 'alertmanager/alertmanager.yml'), 'utf8');
  if (!repoConfig.includes(REPO_WEBHOOK)) throw new Error('alertmanager.yml: webhook URL moved');
  return startOnFreePorts(async () =>
    new GenericContainer(ALERTMANAGER_IMAGE)
      .withNetwork(network)
      .withNetworkAliases('alertmanager')
      .withExtraHosts([{ host: 'host.docker.internal', ipAddress: 'host-gateway' }])
      .withCopyContentToContainer([
        {
          content: repoConfig.replace(REPO_WEBHOOK, options.webhookUrl),
          target: '/etc/alertmanager/alertmanager.yml',
        },
        { content: options.token, target: '/run/secrets/alert_webhook_token' },
      ])
      .withCommand(['--config.file=/etc/alertmanager/alertmanager.yml', '--storage.path=/tmp/am'])
      .withExposedPorts({ container: 9093, host: await freePort() })
      .withWaitStrategy(Wait.forHttp('/-/ready', 9093))
      .start(),
  );
}

async function perses(network: StartedNetwork) {
  return startOnFreePorts(async () =>
    new GenericContainer(PERSES_IMAGE)
      .withNetwork(network)
      .withCopyFilesToContainer([
        { source: resolve(COMPOSE_DIR, 'perses/config.yaml'), target: '/etc/perses/config.yaml' },
      ])
      .withCopyDirectoriesToContainer([
        { source: resolve(COMPOSE_DIR, 'perses/provisioning'), target: '/etc/perses/provisioning' },
      ])
      .withTmpFs({ '/perses': 'rw,mode=1777' })
      .withCommand(['--config=/etc/perses/config.yaml', '--log.level=warning'])
      .withExposedPorts({ container: 8080, host: await freePort() })
      .withWaitStrategy(Wait.forHttp('/api/v1/health', 8080))
      .start(),
  );
}

const url = (container: StartedTestContainer, port: number) =>
  `http://${container.getHost()}:${container.getMappedPort(port)}`;

export async function startObservability(
  options: ObservabilityOptions,
): Promise<StartedObservability> {
  const network = await new Network().start();
  const [otel, prom, alerts, dashboards] = await Promise.all([
    collector(network),
    prometheus(network),
    alertmanager(network, options),
    options.perses ? perses(network) : null,
  ]);
  return {
    otlpEndpoint: url(otel, 4318),
    prometheusUrl: url(prom, 9090),
    alertmanagerUrl: url(alerts, 9093),
    persesUrl: dashboards ? url(dashboards, 8080) : null,
    async stop() {
      await Promise.all([otel.stop(), prom.stop(), alerts.stop(), dashboards?.stop()]);
      await network.stop();
    },
  };
}
