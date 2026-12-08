// Knowledge chat page (T-310). The question box needs `ai.chat.use`; /me only decides what is
// shown, the stream relay's API call is checked again.
import { ChatView } from '../../../../features/ai/ChatView.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { loadMe } from '../../../../lib/me.ts';
import { requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

export default async function ChatPage() {
  const t = await getT();
  const session = await requireSession('/ai/chat');
  const me = await loadMe();
  if (!me?.permissions['ai.chat.use']) return <Forbidden title="ai.chat.title" />;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('ai.chat.title')}</h1>
      <p className="text-sm text-muted">{t('ai.chat.hint')}</p>
      <ChatView csrf={session.csrf} />
    </main>
  );
}
