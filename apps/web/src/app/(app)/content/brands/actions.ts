'use server';
// BFF actions of the Brand Core page (T-312). The API decides permission, scope, state and the
// second-approver rule; these check the shape and forward with the session's token.
import {
  BRAND_NAME_MAX,
  FIELDS,
  fromForm,
  type Brand,
  type CoreForm,
  type CoreStep,
  type CoreVersion,
} from '../../../../features/content/brand-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function saveCore(brandId: string, form: CoreForm): Promise<Outcome<CoreVersion>> {
  if (!UUID.test(brandId) || !FIELDS.every((field) => typeof form[field] === 'string'))
    return invalid;
  const parsed = fromForm(form);
  if (!parsed.ok) return invalid;
  return callApi(`/brands/${brandId}/core/versions`, post(parsed.sections));
}

export async function coreStep(
  brandId: string,
  versionId: string,
  step: CoreStep,
): Promise<Outcome<CoreVersion>> {
  if (!UUID.test(brandId) || !UUID.test(versionId) || !['approve', 'rollback'].includes(step))
    return invalid;
  return callApi(`/brands/${brandId}/core/versions/${versionId}/${step}`, post());
}

const validName = (name: string) =>
  typeof name === 'string' && name.trim().length > 0 && name.length <= BRAND_NAME_MAX;

export async function createBrand(unitId: string, name: string): Promise<Outcome<Brand>> {
  if (!UUID.test(unitId) || !validName(name)) return invalid;
  return callApi('/brands', post({ business_unit_id: unitId, name }));
}

/** Rename under optimistic lock: a stale `version` comes back as 412 VERSION_CONFLICT. */
export async function renameBrand(
  id: string,
  version: number,
  name: string,
): Promise<Outcome<Brand>> {
  if (!UUID.test(id) || !Number.isSafeInteger(version) || !validName(name)) return invalid;
  return callApi(`/brands/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': `"${version}"` },
    body: JSON.stringify({ name }),
  });
}
