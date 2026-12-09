'use server';
// BFF actions of the template studio (T-317): create a template and save a new name/layout version
// (If-Match = template version). Shapes are checked here; the API decides permission and scope.
import {
  isLayout,
  TEMPLATE_KINDS,
  TEMPLATE_NAME_MAX,
  type Template,
  type TemplateLayout,
} from '../../../../features/content/template-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= TEMPLATE_NAME_MAX;
const layoutOf = (layout: TemplateLayout) => {
  const { background, text_color, accent, font_size, align } = layout;
  return { background, text_color, accent, font_size, align };
};

export async function createTemplate(input: {
  brand_id: string;
  kind: string;
  name: string;
  layout: TemplateLayout;
}): Promise<Outcome<Template>> {
  if (typeof input !== 'object' || input === null || !UUID.test(String(input.brand_id)))
    return invalid;
  if (!(TEMPLATE_KINDS as readonly string[]).includes(input.kind)) return invalid;
  if (!isName(input.name) || !isLayout(input.layout)) return invalid;
  const body = { ...input, name: input.name.trim(), layout: layoutOf(input.layout) };
  return callApi('/templates', post(body));
}

export async function updateTemplate(
  id: string,
  version: number,
  input: { name: string; layout: TemplateLayout },
): Promise<Outcome<Template>> {
  if (!UUID.test(id) || !Number.isSafeInteger(version) || version < 1) return invalid;
  if (!isName(input?.name) || !isLayout(input.layout)) return invalid;
  return callApi(`/templates/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': `"${version}"` },
    body: JSON.stringify({ name: input.name.trim(), layout: layoutOf(input.layout) }),
  });
}
