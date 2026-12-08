// UI language (T-342, NFR-003): the user's own choice (`orgs.user_profile.ui_locale`), else the
// tenant's `org.locale` setting, else Persian. PUT /me/locale changes only the caller's profile.
import type { Access } from '@lavin/authz';
import { LOCALES, resolveLocale, type Locale } from '@lavin/i18n';
import { activeValues } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';

export const TENANT_LOCALE = 'org.locale';

export async function userLocale(pool: Pool, access: Access): Promise<Locale> {
  const [profile, values] = await Promise.all([
    access.userId
      ? pool.query<{ ui_locale: string | null }>(
          'SELECT ui_locale FROM orgs.user_profile WHERE id = $1 AND tenant_id = $2',
          [access.userId, access.tenantId],
        )
      : null,
    activeValues(pool, access.tenantId, 'prod', [TENANT_LOCALE]),
  ]);
  return resolveLocale(profile?.rows[0]?.ui_locale, values.get(TENANT_LOCALE)?.value);
}

const body = z.strictObject({ locale: z.enum(LOCALES as [Locale, ...Locale[]]) });

export function localeRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['iam'], body, response: { 200: body } };
    app.put(
      '/me/locale',
      { config: { permission: 'authenticated' }, schema },
      async (request, reply) => {
        const access = request.access as Access;
        const { locale } = request.body;
        // A token without a Lavin profile (service account, first request) has nothing to keep.
        const userId = access.userId;
        if (!userId) return sendProblem(request, reply, { status: 409, code: 'NO_USER_PROFILE' });
        await transaction(options.pool, async (tx) => {
          await tx.query(
            'UPDATE orgs.user_profile SET ui_locale = $3 WHERE id = $1 AND tenant_id = $2',
            [userId, access.tenantId, locale],
          );
          await writeAudit(tx, {
            tenant_id: access.tenantId,
            actor_type: 'user',
            actor_id: userId,
            action: 'iam.locale.change',
            entity_type: 'orgs.user_profile',
            entity_id: userId,
            changes: { ui_locale: locale },
            outcome: 'success',
            correlation_id: request.id,
          });
        });
        return { locale };
      },
    );
  };
}
