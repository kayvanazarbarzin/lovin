// Marketing settings (T-321).
import type { SettingDefinition } from './definition.ts';

/**
 * Base of printed short links (`<base>/l/<code>`); unset = the web URL of the installation. The
 * redirect resolves codes on any host, so changing it changes only how links are printed; links
 * already out keep working while the old host still reaches Lavin.
 */
export const SHORT_LINK_BASE_DEFINITION: SettingDefinition = {
  key: 'marketing.short_link_base_url',
  valueType: 'url',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  labelFa: 'نشانی پایهٔ لینک‌های کوتاه',
};
