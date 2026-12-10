import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { problemSchema } from './problem.ts';

const scopes = ['tenant', 'business_unit', 'team', 'assigned', 'own'] as const;
const meSchema = z.object({
  id: z.guid().optional(),
  display_name: z.string().optional(),
  locale: z.string(),
  /** Setting `org.week_start` (T-348): the Jalali calendar and date pickers start weeks on it. */
  week_start: z.enum(['saturday', 'sunday', 'monday']),
  tenant_id: z.guid(),
  teams: z.array(z.guid()),
  permissions: z.record(z.string(), z.enum(scopes)),
});

/** The UI contract has one scope per key. The API retains every restriction for scopeFilter. */
function permissionScopes(access: Access) {
  return Object.fromEntries(
    Object.entries(access.grants)
      .filter(([, grants]) => grants.length)
      .map(([key, grants]) => {
        const rank = grants.reduce(
          (broadest, grant) =>
            Math.min(
              broadest,
              grant.reduce((narrowest, rule) => Math.max(narrowest, scopes.indexOf(rule.scope)), 0),
            ),
          scopes.length - 1,
        );
        return [key, scopes[rank] ?? 'own'];
      }),
  );
}

/** UI language of the caller (T-342); without a resolver the identity's locale, else `fa`. */
export type ResolveLocale = (access: Access) => Promise<string>;
/** The tenant's first day of the week (T-348); without a resolver Saturday. */
export type ResolveWeekStart = (access: Access) => Promise<'saturday' | 'sunday' | 'monday'>;

export const meRoutes =
  (options: {
    resolveLocale?: ResolveLocale | undefined;
    resolveWeekStart?: ResolveWeekStart | undefined;
  }): FastifyPluginAsyncZod =>
  async (app) => {
    const { resolveLocale, resolveWeekStart } = options;
    app.get(
      '/me',
      {
        config: { permission: 'authenticated' },
        schema: {
          tags: ['iam'],
          summary: 'Current user',
          response: { 200: meSchema, 401: problemSchema },
        },
      },
      async (request) => {
        const principal = request.principal;
        const access = request.access;
        if (!principal || !access) throw new Error('authentication hook did not run');
        const displayName = access.profile?.displayName ?? principal.displayName;
        return {
          ...(access.userId ? { id: access.userId } : {}),
          ...(displayName ? { display_name: displayName } : {}),
          locale: resolveLocale
            ? await resolveLocale(access)
            : ((access.profile ? access.profile.locale : principal.locale) ?? 'fa'),
          week_start: resolveWeekStart ? await resolveWeekStart(access) : 'saturday',
          tenant_id: principal.tenantId,
          teams: access.teamIds,
          permissions: permissionScopes(access),
        };
      },
    );
  };
