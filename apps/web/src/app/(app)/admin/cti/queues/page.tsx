// Call-center admin page (T-582, T-520 follow-up): the skill each PBX queue needs and each agent's
// skills. Agents are the people mapped to an extension on a connection; their names come from the
// user directory when the caller may read it (else the id is shown).
import {
  AgentSkillsAdmin,
  type NamedAgent,
} from '../../../../../features/cti/AgentSkillsAdmin.tsx';
import { QueueAdmin } from '../../../../../features/cti/QueueAdmin.tsx';
import type { Connection } from '../../../../../features/cti/connection-model.ts';
import { agentsOf, type AdminQueue } from '../../../../../features/cti/queue-admin-model.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { getT } from '../../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { userNames } from '../../users/actions.ts';

export const dynamic = 'force-dynamic';
const FLAG = 'feature.cti.queues';

/** Every connection's extension mapping, as agents; a refused mapping adds no one. */
async function loadAgents(session: Session, connections: Connection[]): Promise<NamedAgent[]> {
  const mappings = await Promise.all(
    connections.map(async (connection) => {
      const response = await apiFetch(session, `/cti/connections/${connection.id}/extensions`);
      if (!response.ok) return [];
      return ((await response.json()) as { extensions: { extension: string; user_id: string }[] })
        .extensions;
    }),
  );
  const agents = agentsOf(mappings.flat());
  const names = await userNames(agents.map((agent) => agent.userId));
  return agents.map((agent) => ({ ...agent, name: names[agent.userId] ?? agent.userId }));
}

async function FlagOff() {
  const t = await getT();
  return (
    <main className="flex flex-col gap-2 p-6">
      <h1 className="text-xl font-semibold">{t('cti.queues.title')}</h1>
      <p>
        {t('cti.queues.off')}{' '}
        <a className="text-brand-700 underline" href={`/admin/settings/${FLAG}`}>
          {t('cti.queues.turnOn')}
        </a>
      </p>
    </main>
  );
}

export default async function QueuesAdminPage() {
  const t = await getT();
  const session = await requireSession('/admin/cti/queues');
  const [queues, connections] = await Promise.all([
    apiFetch(session, '/cti/queues'),
    apiFetch(session, '/cti/connections'),
  ]);
  if (queues.status === 403 || connections.status === 403)
    return <Forbidden title="cti.queues.title" />;
  if (queues.status === 404) return <FlagOff />;
  if (!queues.ok || !connections.ok)
    throw new Error(`queues: ${queues.status}, connections: ${connections.status}`);
  const queueList = ((await queues.json()) as { items: AdminQueue[] }).items;
  const connectionList = (await connections.json()) as Connection[];
  const agents = await loadAgents(session, connectionList);
  const choices = connectionList.map((item) => ({ id: item.id, name: item.name }));
  return (
    <main className="flex max-w-6xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('cti.queues.title')}</h1>
        <p className="text-sm text-muted">{t('cti.queues.intro')}</p>
      </header>
      <QueueAdmin queues={queueList} connections={choices} />
      <AgentSkillsAdmin agents={agents} />
    </main>
  );
}
