// Call recording playback (T-571): the API's one-time link and the player's messages.
import type { MessageKey } from '@lavin/i18n';

const LINK_PREFIX = '/api/v1/public/cti/recordings/';
/** The API's link token: 32 random bytes, base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

/** The token of the API's one-time recording link; null for anything else. */
export function recordingToken(url: string) {
  if (!url.startsWith(LINK_PREFIX)) return null;
  const token = url.slice(LINK_PREFIX.length);
  return TOKEN.test(token) ? token : null;
}

/** Where the player loads a recording from (the BFF route). */
export function recordingHref(id: string, download = false) {
  return `/cti/recordings/${id}${download ? '?download=1' : ''}`;
}

/** The player's message for a recording that did not load, by the BFF route's status. */
export function recordingProblem(status: number): MessageKey {
  if (status === 404) return 'callRecording.notFound';
  if (status === 409) return 'callRecording.notReady';
  if (status === 503) return 'callRecording.storageOff';
  return 'callRecording.failed';
}
