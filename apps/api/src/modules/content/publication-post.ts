// What a publication posts (T-324): the reviewed version's text blocks as plain text (list lines as
// bullets, other blocks as paragraphs) and, with a render, its image. A native channel post needs
// an active account with verified `channel_post` and `text` (and `media` for an image, ADR-005
// §Channel 6); it takes one image with a caption, so a carousel, or text over the Bot API limits,
// goes to the manual handoff instead. The channel gateway checks the capabilities again at send
// time and answers `manual_handoff` itself when they changed meanwhile.
import type { CapabilityMatrix } from '@lavin/channel-gateway';
import type { Queryable } from '@lavin/events';
import type { Block } from './draft-body.ts';
import type { Bundle, PublicationRow } from './publications.ts';
import type { RenderFile } from './renders.ts';

const TEXT_MAX = 4096;
const CAPTION_MAX = 1024;

export interface Attachment {
  object_key: string;
  name: string;
  content_type: string;
}
export interface Post {
  bundle: Bundle;
  /** Stored files of the render, in order. */
  files: RenderFile[];
}
export interface Account {
  status: string;
  capabilities: CapabilityMatrix;
}

export function postText(blocks: Block[]) {
  const paragraphs = blocks
    .filter((block) => block.type !== 'image')
    .map((block) => {
      const lines = block.text.split('\n').map((line) => line.trim());
      const kept = lines.filter((line) => line !== '');
      return block.type === 'list' ? kept.map((line) => `• ${line}`).join('\n') : kept.join('\n');
    });
  return paragraphs.filter((text) => text !== '').join('\n\n');
}

/** The text and render files of the publication's version. */
export async function postOf(db: Queryable, publication: PublicationRow): Promise<Post> {
  const { rows } = await db.query<{ blocks: Block[]; files: RenderFile[] | null }>(
    `SELECT v.body -> 'blocks' AS blocks,
            (SELECT r.files FROM cntn.render r WHERE r.id = $3 AND r.status = 'done') AS files
       FROM cntn.draft_version v WHERE v.draft_id = $1 AND v.number = $2`,
    [publication.draft_id, publication.version_number, publication.render_id],
  );
  const row = rows[0];
  if (!row) throw new Error(`publication ${publication.id}: version missing`);
  const files = row.files ?? [];
  const bundle: Bundle = {
    text: postText(row.blocks),
    render_id: files.length > 0 ? publication.render_id : null,
    files: files.map((file) => ({ number: file.number, media_type: file.media_type })),
  };
  return { bundle, files };
}

const verified = (account: Account, capability: string) =>
  Boolean(account.capabilities[capability]?.verified_at);

/** Why the post cannot go out natively (stored as the handoff reason), or null. */
export function nativeRefusal(account: Account, post: Post): string | null {
  if (account.status !== 'active') return 'ACCOUNT_NOT_ACTIVE';
  for (const capability of ['channel_post', 'text'])
    if (!verified(account, capability)) return `UNSUPPORTED_CAPABILITY: ${capability}`;
  const image = post.files.length > 0;
  if (post.files.length > 1) return 'MULTI_IMAGE_POST';
  if (image && !verified(account, 'media')) return 'UNSUPPORTED_CAPABILITY: media';
  const { text } = post.bundle;
  if (text === '') return 'NOTHING_TO_POST';
  if (text.length > (image ? CAPTION_MAX : TEXT_MAX)) return 'TEXT_TOO_LONG';
  return null;
}

/** The render's single image as a send attachment, or undefined for a text post. */
export function attachmentOf(post: Post): Attachment | undefined {
  const file = post.files[0];
  if (!file || !post.bundle.render_id) return undefined;
  const name = `${post.bundle.render_id}-${file.number}.png`;
  return { object_key: file.object_key, name, content_type: file.media_type };
}
