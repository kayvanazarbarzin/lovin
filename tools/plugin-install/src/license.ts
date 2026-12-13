// ADR-012 §6: the manifest's SPDX license and every component of the image SBOM (CycloneDX JSON)
// go through the license gate's allowlist. A component without a license is unknown and refused,
// unless `license-policy.json` (the machine side of LICENSE-DECISION) lists a plugin exception.
import { findViolations, type InstalledPackage, type LicensePolicy } from '@lavin/license-gate';
import { refuse } from './refusal.ts';

interface CycloneLicense {
  license?: { id?: string; name?: string };
  expression?: string;
}

interface Component {
  name?: string;
  version?: string;
  licenses?: CycloneLicense[];
}

export interface Sbom {
  bomFormat?: string;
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

// Several license entries on one component all apply, so each is checked on its own.
function componentPackages(component: Component): InstalledPackage[] {
  const name = component.name ?? '(unnamed component)';
  const terms = (component.licenses ?? [])
    .map((entry) => entry.expression ?? entry.license?.id ?? '')
    .filter((term) => term !== '');
  if (terms.length === 0) return [{ name, license: '', scope: 'prod' }];
  return terms.map((license) => ({ name, license, scope: 'prod' }));
}

export function checkLicenses(input: {
  pluginId: string;
  manifestLicense: string;
  sbom: Sbom;
  policy: PluginLicensePolicy;
}) {
  if (input.sbom.bomFormat !== 'CycloneDX' || !Array.isArray(input.sbom.components))
    refuse('SBOM_MISMATCH', 'the SBOM is not a CycloneDX JSON document');
  const packages: InstalledPackage[] = [
    { name: input.pluginId, license: input.manifestLicense, scope: 'prod' },
    ...(input.sbom.components ?? []).flatMap(componentPackages),
  ];
  const excepted = (input.policy.pluginExceptions ?? []).filter(
    (exception) => exception.plugin === input.pluginId,
  );
  const violations = findViolations(packages, input.policy).filter(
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
