'use server';
// BFF actions of the notifications page (T-568). The API binds each call to the caller's own
// profile (another user's notification is 404); these check the shape and forward with the session.
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { readUnreadCount } from '../../../features/notifications/load.ts';
import {
  missingChatId,
  preferencesFromForm,
  targetOf,
  type PreferenceState,
} from '../../../features/notifications/model.ts';
import { callApi, post, UUID } from '../../../lib/api-call.ts';

/** The header bell's unread count, read again after a live notification (T-570); `null`: unknown. */
export async function countUnread() {
  return readUnreadCount();
}

export async function markNotificationRead(id: string): Promise<undefined> {
  if (typeof id !== 'string' || !UUID.test(id)) return;
  await callApi(`/notifications/${id}/read`, post());
  revalidatePath('/notifications');
}

/** Marks the notification read and opens the page it is about (only Lavin's own pages). */
export async function openNotification(item: {
  id: string;
  template: string;
  params: unknown;
}): Promise<undefined> {
  await markNotificationRead(item.id);
  const target = targetOf(item);
  if (target) redirect(target);
}

export async function savePreferences(
  _previous: PreferenceState,
  form: FormData,
): Promise<PreferenceState> {
  const items = preferencesFromForm(form);
  if (missingChatId(items)) return { status: 'error', reason: 'bale_chat_id' };
  const saved = await callApi('/me/notification-preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  if (!saved.ok) return { status: 'error', reason: 'failed' };
  revalidatePath('/notifications');
  return { status: 'saved' };
}
