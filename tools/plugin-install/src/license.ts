// ADR-012 §6: the manifest's SPDX license and every component of the image SBOM (CycloneDX JSON,
// nested components included) go through the license gate's allowlist. A component without an
// SPDX license is unknown and refused, unless `license-policy.json` (the machine side of
// LICENSE-DECISION) lists a plugin exception. The npm-only corrections and dev exceptions of that
// policy do not apply to plugin images.
import { findViolations, type InstalledPackage, type LicensePolicy } from '@lavin/license-gate';
import { refuse } from './refusal.ts';

interface CycloneLicense {
  license?: { id?: string; name?: string };
  expression?: string;
}

interface Component {
  name?: unknown;
  licenses?: unknown;
  components?: unknown;
}

export interface Sbom {
  bomFormat?: string;
  metadata?: { component?: Component };
  components?: Component[];
}

/** A reviewed off-allowlist component of one plugin's image, recorded in LICENSE-DECISION. */
export interface PluginException {
  plugin: string;
  package: string;
  license: string;
  reason: string;
}

export type PluginLicensePolicy = LicensePolicy & { pluginExceptions?: PluginException[] };

/** Every component, depth first; the image itself (metadata) only when it names licenses. */
function allComponents(sbom: Sbom) {
  const found: Component[] = [];
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list as unknown[]) {
      if (item === null || typeof item !== 'object') continue;
      found.push(item as Component);
      walk((item as Component).components);
    }
  };
  const image = sbom.metadata?.component;
  if (Array.isArray(image?.licenses) && image.licenses.length > 0) found.push(image);
  walk(image?.components);
  walk(sbom.components);
  return found;
}

// Several license entries on one component all apply; an entry without an SPDX id or expression
// (a free-text `name`) is unknown, so it is checked as no license at all.
function componentPackages(component: Component): InstalledPackage[] {
  const name = typeof component.name === 'string' ? component.name : '(unnamed component)';
  const entries = Array.isArray(component.licenses) ? (component.licenses as CycloneLicense[]) : [];
  const terms = entries.map((entry) => entry?.expression ?? entry?.license?.id ?? '');
  return (terms.length > 0 ? terms : ['']).map((license) => ({
    name,
    license: typeof license === 'string' ? license : '',
    scope: 'prod',
  }));
}

export function checkLicenses(input: {
  pluginId: string;
  manifestLicense: string;
  sbom: Sbom;
  policy: PluginLicensePolicy;
}) {
  const sbom = input.sbom as Sbom | null;
  if (sbom?.bomFormat !== 'CycloneDX' || !Array.isArray(sbom.components))
    return refuse('SBOM_MISMATCH', 'the SBOM is not a CycloneDX JSON document');
  const packages: InstalledPackage[] = [
    { name: input.pluginId, license: input.manifestLicense, scope: 'prod' },
    ...allComponents(sbom).flatMap(componentPackages),
  ];
  const excepted = (input.policy.pluginExceptions ?? []).filter(
    (exception) => exception.plugin === input.pluginId,
  );
  const policy = { allow: input.policy.allow, devExceptions: [] };
  const violations = findViolations(packages, policy).filter(
    (violation) =>
      violation.name === input.pluginId ||
      !excepted.some(
        (item) => item.package === violation.name && item.license === violation.license,
      ),
  );
  if (violations.length === 0) return;
  const listed = violations.slice(0, 5).map((item) => `${item.name} (${item.license || 'none'})`);
  refuse('LICENSE_NOT_ALLOWED', listed.join(', ') + (violations.length > 5 ? ', …' : ''));
}
