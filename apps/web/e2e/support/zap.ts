// OWASP ZAP (Apache-2.0) as a one-shot test container (T-417): runs a packaged scan script with the
// work folder mounted at /zap/wrk and reads its traditional JSON report.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { GenericContainer, Wait } from 'testcontainers';

// ZAP 2.17.1 = the `stable` tag of 2026-11-29 (≥ 7 days old when pinned).
const ZAP_IMAGE =
  'ghcr.io/zaproxy/zaproxy:2.17.1@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c';
const RISKS = ['Informational', 'Low', 'Medium', 'High'];

interface Alert {
  pluginid: string;
  name: string;
  riskcode: string;
  count: string;
  instances?: { uri: string; method: string }[];
}
export interface ZapReport {
  site: { '@name': string; alerts: Alert[] }[];
}

/**
 * `-I`: warnings do not fail the script; the test judges the report itself. `environment` passes
 * ZAP's own variables, e.g. `ZAP_AUTH_HEADER_VALUE` for an authenticated scan (T-549).
 */
export async function runZap(
  work: string,
  name: string,
  command: string[],
  environment: Record<string, string> = {},
): Promise<ZapReport> {
  const container = await new GenericContainer(ZAP_IMAGE)
    .withCommand([...command, '-I', '-J', `${name}.json`, '-r', `${name}.html`])
    .withEnvironment(environment)
    .withBindMounts([{ source: work, target: '/zap/wrk', mode: 'rw' }])
    .withExtraHosts([{ host: 'host.docker.internal', ipAddress: 'host-gateway' }])
    .withWaitStrategy(Wait.forOneShotStartup())
    .withStartupTimeout(900_000)
    .start();
  await container.stop();
  return JSON.parse(await readFile(resolve(work, `${name}.json`), 'utf8')) as ZapReport;
}

export function summarize(reports: Record<string, ZapReport>) {
  const high: string[] = [];
  const medium: string[] = [];
  const lines = ['# ZAP baseline — ' + new Date().toISOString(), ''];
  for (const [name, report] of Object.entries(reports)) {
    lines.push(
      `## ${name}`,
      '',
      '| Risk | Alert (plugin) | Count | Example |',
      '|---|---|---|---|',
    );
    const alerts = report.site.flatMap((site) => site.alerts);
    alerts.sort((a, b) => Number(b.riskcode) - Number(a.riskcode));
    for (const alert of alerts) {
      const risk = RISKS[Number(alert.riskcode)] ?? alert.riskcode;
      const example = alert.instances?.[0];
      const where = example ? `${example.method} ${example.uri}` : '';
      lines.push(`| ${risk} | ${alert.name} (${alert.pluginid}) | ${alert.count} | ${where} |`);
      if (alert.riskcode === '3') high.push(`${name}: ${alert.name} (${alert.pluginid})`);
      if (alert.riskcode === '2') medium.push(`${name}: ${alert.name} (${alert.pluginid})`);
    }
    if (alerts.length === 0) lines.push('| – | no alert | 0 | |');
    lines.push('');
  }
  return { high, medium, markdown: lines.join('\n') };
}
