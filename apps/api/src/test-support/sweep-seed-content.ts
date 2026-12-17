// Security sweep (T-417): the victim tenant's content, marketing and admin rows (sweep-seed.ts).
import type { Add, Ids, Victim } from './sweep-insert.ts';
import { seedCampaignWork } from './sweep-seed-marketing.ts';

const DAY = 86_400_000;

export async function seedContent(add: Add, victim: Victim & { account: string }): Promise<Ids> {
  const drafts = await seedDrafts(add, victim);
  const draft = { business_unit_id: victim.unit, draft_id: drafts['draft'], version_number: 1 };
  const render = await add('cntn.render', {
    ...draft,
    template_id: drafts['template'],
    template_version: 1,
    kind: 'post',
    format: {},
    requested_by: victim.owner,
  });
  const publication = await add('cntn.publication', {
    ...draft,
    review_id: drafts['review'],
    account_id: victim.account,
    chat_id: 'chat-1',
    requested_by: victim.owner,
  });
  const marketing = await seedMarketing(add, victim);
  const asset = await seedAsset(add, victim);
  return {
    ...drafts,
    render,
    publication,
    asset,
    transcript: await seedTranscript(add, victim, asset),
    videoProject: await add('cntn.video_project', {
      business_unit_id: victim.unit,
      owner_id: victim.owner,
      title: 'ویدئو',
      preset: '9:16',
      timeline: JSON.stringify({ tracks: [] }),
    }),
    ...marketing,
    ...(await seedCampaignWork(add, victim, { ...drafts, ...marketing })),
    ...(await seedAdmin(add, victim)),
  };
}

async function seedDrafts(add: Add, victim: Victim): Promise<Ids> {
  const owned = { business_unit_id: victim.unit, owner_id: victim.owner };
  const by = { created_by: victim.owner };
  const brand = await add('cntn.brand', { business_unit_id: victim.unit, name: 'نشان' });
  const branded = { ...owned, brand_id: brand };
  const draft = await add('cntn.draft', { ...branded, format: 'article', title: 'نوشته' });
  const blocks = { blocks: [{ type: 'paragraph', dir: 'rtl', text: 'متن', asset_id: null }] };
  await add('cntn.draft_version', { draft_id: draft, number: 1, body: blocks, ...by }, 'draft_id');
  const unit = { business_unit_id: victim.unit, brand_id: brand };
  const template = await add('cntn.template', { ...unit, kind: 'post', name: 'قالب' });
  const look = { background: '#ffffff', text_color: '#111111', accent: '#0055aa' };
  const layout = {
    template_id: template,
    number: 1,
    layout: { ...look, font_size: 32, align: 'start' },
    ...by,
  };
  await add('cntn.template_version', layout, 'template_id');
  return {
    brand,
    draft,
    template,
    review: await add('cntn.review', {
      draft_id: draft,
      version_number: 1,
      status: 'approved',
      submitted_by: victim.owner,
    }),
    brandCoreVersion: await add('cntn.brand_core_version', {
      ...unit,
      number: 1,
      sections: {},
      ...by,
    }),
    brief: await add('cntn.brief', { ...branded, title: 'خلاصه' }),
    idea: await add('cntn.idea', { ...branded, body: 'ایده', normalized_body: 'ایده' }),
  };
}

async function seedAsset(add: Add, victim: Victim): Promise<string> {
  const owned = { business_unit_id: victim.unit, owner_id: victim.owner };
  const asset = await add('cntn.asset', { ...owned, kind: 'image', title: 'تصویر' });
  const file = {
    object_key: `${victim.tenant}/asset.png`,
    file_name: 'asset.png',
    file_type: 'png',
  };
  const media = { media_type: 'image/png', size_bytes: 1, scan_status: 'clean' };
  const version = { asset_id: asset, number: 1, ...file, ...media, created_by: victim.owner };
  await add('cntn.asset_version', version, 'asset_id');
  return asset;
}

async function seedTranscript(add: Add, victim: Victim, asset: string): Promise<string> {
  const by = { created_by: victim.owner };
  const placed = { business_unit_id: victim.unit, asset_id: asset, language: 'fa' };
  const transcript = await add('cntn.transcript', { ...placed, ...by });
  const segments = JSON.stringify([{ start: 0, end: 1, text: 'سلام' }]);
  const version = { transcript_id: transcript, number: 1, segments, origin: 'person', ...by };
  await add('cntn.transcript_version', version, 'transcript_id');
  return transcript;
}

async function seedMarketing(add: Add, victim: Victim): Promise<Ids> {
  const owned = { business_unit_id: victim.unit, owner_id: victim.owner };
  const period = {
    starts_at: new Date(Date.now() + DAY),
    ends_at: new Date(Date.now() + 30 * DAY),
  };
  const workspace = await add('mktg.workspace', { ...owned, name: 'فضای کار', ...period });
  const plan = { ...owned, workspace_id: workspace, team_id: victim.team, ...period };
  const campaign = await add('mktg.campaign', { ...plan, name: 'کمپین' });
  const segment = await add('mktg.segment', { ...owned, name: 'بخش' });
  const rules = { channel: 'email', definition: { rules: [] }, created_by: victim.owner };
  await add('mktg.segment_version', { segment_id: segment, number: 1, ...rules }, 'segment_id');
  const placed = { business_unit_id: victim.unit, campaign_id: campaign };
  const form = {
    code: 'SweepForm1',
    title: 'فرم',
    fields: JSON.stringify([]),
    consent_text: 'رضایت',
  };
  return {
    workspace,
    campaign,
    segment,
    touchpoint: await add('mktg.touchpoint', { ...placed, channel: 'email' }),
    leadForm: await add('mktg.lead_form', { ...placed, ...form, created_by: victim.owner }),
  };
}

async function seedAdmin(add: Add, victim: Victim): Promise<Ids> {
  // A tenant role (tenant_id set), unlike the shared templates.
  const role = await add('auth.role', { key: 'sweep_mapped', name_fa: 'نقش نگاشت' });
  return {
    groupMapping: await add('auth.group_role_mapping', {
      group_ref: 'cn=sweep',
      role_id: role,
      scope_type: 'tenant',
    }),
    mappingRequest: await add('auth.change_request', {
      kind: 'group_mapping',
      payload: {},
      requested_by: victim.owner,
    }),
    pluginRequest: await add('auth.change_request', {
      kind: 'plugin.enable',
      payload: { plugin_id: 'sweep.plugin', permissions: [], scope_type: 'tenant', scope_id: null },
      requested_by: victim.owner,
    }),
  };
}
