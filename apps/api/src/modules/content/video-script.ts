// Template video from a script (T-557, ADR-013 §3a; behind `feature.content.video_edit`): a
// reviewed `video_script` draft becomes a video project the user edits before rendering. One scene
// per text block (paragraph, quote, list, call to action), in order. A scene lasts as long as its
// subtitles take to read — the text in cues of at most two lines of 42 characters (T-518's line
// rule), each cue CHARS_PER_SECOND characters a second and at least MIN_CUE_TENTHS — so scene
// lengths follow the text. Tracks, bottom first: one brand image under the whole video (picked,
// else the approved Brand Core's logo when it is a usable image of the unit; none = black), a text
// card per scene (the heading that opens its section, else the draft's title) and the subtitle
// cues; over 600 s or 64 items is "too long". "Reviewed" = the current
// version was saved by a person; an AI version not yet accepted is refused, as for review (T-318).
// No voice-over yet: it waits for the owner's voice choice (T-558).
import type { ClientBase } from 'pg';
import { approvedCore, currentIsAi } from './ai-copy.ts';
import type { Actor } from './assets.ts';
import { ASSET_UPLOAD } from './assets.ts';
import { unitAccess } from './brands.ts';
import type { Block } from './draft-body.ts';
import { DRAFT_VIEW, findDraft, findVersion, type DraftRow } from './drafts.ts';
import { MAX_INPUT_BYTES } from './media-jobs.ts';
import { MAX_LINES, wrap } from './subtitles.ts';
import { createVideoProject } from './video-projects.ts';
import {
  MAX_ITEMS,
  MAX_SECONDS,
  timelineSchema,
  type Preset,
  type Timeline,
} from './video-timeline.ts';

const SCRIPT_FORMAT = 'video_script';
const SCENE_BLOCKS: ReadonlySet<Block['type']> = new Set(['paragraph', 'quote', 'list', 'cta']);
const CHARS_PER_SECOND = 15;
const MIN_CUE_TENTHS = 15;
const MAX_TEXT = 200;

interface Cue {
  text: string;
  tenths: number;
}
interface Scene {
  card: string;
  cues: Cue[];
}
interface ImageRef {
  asset_id: string;
  version: number;
}

function cuesOf(paragraph: string): Cue[] {
  const lines = wrap(paragraph);
  const cues: Cue[] = [];
  for (let index = 0; index < lines.length; index += MAX_LINES) {
    const text = lines
      .slice(index, index + MAX_LINES)
      .join(' ')
      .slice(0, MAX_TEXT);
    const tenths = Math.max(MIN_CUE_TENTHS, Math.ceil((text.length * 10) / CHARS_PER_SECOND));
    cues.push({ text, tenths });
  }
  return cues;
}

/** The scenes of a script: each text block under the heading before it (else the title). */
function scenesOf(blocks: Block[], title: string): Scene[] {
  let heading = title.trim().slice(0, MAX_TEXT);
  const scenes: Scene[] = [];
  for (const item of blocks) {
    const text = item.text.trim();
    if (item.type === 'heading' && text) heading = text.slice(0, MAX_TEXT);
    if (SCENE_BLOCKS.has(item.type) && text) scenes.push({ card: heading, cues: cuesOf(text) });
  }
  return scenes;
}

const seconds = (tenths: number) => tenths / 10;

/** The scenes on up to three visual tracks; null when too long or with too many items. */
function tracksOf(scenes: Scene[], image: ImageRef | null): Timeline | null {
  const cards: object[] = [];
  const subtitles: object[] = [];
  let at = 0;
  for (const scene of scenes) {
    const length = scene.cues.reduce((sum, cue) => sum + cue.tenths, 0);
    const span = { start: seconds(at), duration: seconds(length) };
    cards.push({ type: 'text', role: 'card', text: scene.card, ...span });
    for (const cue of scene.cues) {
      const timing = { start: seconds(at), duration: seconds(cue.tenths) };
      subtitles.push({ type: 'text', role: 'subtitle', text: cue.text, ...timing });
      at += cue.tenths;
    }
  }
  const images = image ? [{ type: 'image', ...image, start: 0, duration: seconds(at) }] : [];
  const items = images.length + cards.length + subtitles.length;
  if (seconds(at) > MAX_SECONDS || items > MAX_ITEMS) return null;
  const tracks = [images, cards, subtitles]
    .filter((list) => list.length > 0)
    .map((list) => ({ kind: 'visual', items: list }));
  return timelineSchema.parse({ tracks });
}

export function scriptTimeline(input: { title: string; blocks: Block[]; image: ImageRef | null }) {
  const scenes = scenesOf(input.blocks, input.title);
  if (scenes.length === 0) return 'VIDEO_EMPTY' as const;
  return tracksOf(scenes, input.image) ?? ('SCRIPT_TOO_LONG' as const);
}

/** The approved Brand Core's logo (current version) when it is a usable image of the draft's unit;
 * else none, so a default the person did not pick never refuses the script. */
async function brandImage(tx: ClientBase, tenantId: string, draft: DraftRow) {
  const logo = (await approvedCore(tx, draft.brand_id))?.sections.logo_asset_id;
  if (!logo) return null;
  const { rows } = await tx.query<ImageRef>(
    `SELECT a.id AS asset_id, a.current_version AS version FROM cntn.asset a
       JOIN cntn.asset_version v ON v.asset_id = a.id AND v.number = a.current_version
      WHERE a.id = $1 AND a.tenant_id = $2 AND a.business_unit_id = $3 AND a.kind = 'image'
        AND a.deleted_at IS NULL AND coalesce(a.licence_expires_at > now(), true)
        AND v.size_bytes <= $4`,
    [logo, tenantId, draft.business_unit_id, MAX_INPUT_BYTES],
  );
  return rows[0] ?? null;
}

interface ScriptInput {
  draft_id: string;
  preset: Preset;
  image: ImageRef | null;
}

/** A project from a script draft the caller may view, in its unit (asset upload needed there). */
export async function projectFromScript(tx: ClientBase, actor: Actor, input: ScriptInput) {
  const draft = await findDraft(tx, actor.access, { id: input.draft_id, permission: DRAFT_VIEW });
  if (!draft) return 'missing' as const;
  if ((await unitAccess(tx, actor.access, draft.business_unit_id, ASSET_UPLOAD)) !== 'allowed')
    return 'denied' as const;
  if (draft.format !== SCRIPT_FORMAT) return 'DRAFT_NOT_SCRIPT' as const;
  if (await currentIsAi(tx, draft)) return 'AI_VERSION_NOT_ACCEPTED' as const;
  const version = await findVersion(tx, draft.id, draft.current_version);
  const image = input.image ?? (await brandImage(tx, actor.access.tenantId, draft));
  const blocks = version?.body.blocks ?? [];
  const timeline = scriptTimeline({ title: draft.title, blocks, image });
  if (typeof timeline === 'string') return timeline;
  const origin = { draft_id: draft.id, draft_version: draft.current_version };
  const project = { title: draft.title, preset: input.preset, timeline };
  return createVideoProject(tx, actor, {
    ...project,
    business_unit_id: draft.business_unit_id,
    origin,
  });
}
