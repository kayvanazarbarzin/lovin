// Security sweep (T-417): the victim tenant's F6 marketing rows — ad spend, experiments, nurture
// programs and AI campaign suggestions — on the campaign that sweep-seed-content.ts seeds.
import { randomUUID } from 'node:crypto';
import type { Add, Ids, Victim } from './sweep-insert.ts';

type Values = Record<string, unknown>;

export async function seedCampaignWork(add: Add, victim: Victim, ids: Ids): Promise<Ids> {
  const owner = { business_unit_id: victim.unit, created_by: victim.owner };
  const placed = { ...owner, campaign_id: ids['campaign'] };
  const nurtureProgram = await add('mktg.nurture_program', { ...owner, name: 'پرورش' });
  const steps = JSON.stringify([]);
  const version = { program_id: nurtureProgram, number: 1, steps, created_by: victim.owner };
  await add('mktg.nurture_version', version, 'program_id');
  return {
    ...(await seedAds(add, owner, placed)),
    experiment: await add('mktg.experiment', {
      ...placed,
      touchpoint_id: ids['touchpoint'],
      name: 'آزمایش',
      target: 'touchpoint_text',
      metric: 'click',
      min_sample: 100,
      max_days: 14,
      significance: 0.05,
    }),
    nurtureProgram,
    campaignSuggestion: await add('mktg.campaign_suggestion', {
      ...placed,
      brand_id: ids['brand'],
      brief: 'خلاصه',
      steps,
      ai: {
        prompt_key: 'marketing.campaign_plan',
        prompt_version: 1,
        model_version: 'qwen2.5:7b',
        trace_id: randomUUID(),
        brand_core_version_id: randomUUID(),
        brand_core_version: 1,
        sources: [],
        flags: [],
        removed: { uncited_claim: 0, forbidden_word: 0 },
      },
    }),
  };
}

async function seedAds(add: Add, owner: Values, placed: Values): Promise<Ids> {
  const adAccount = await add('mktg.ad_account', {
    ...owner,
    platform: 'other',
    external_id: 'sweep-account',
    name: 'حساب تبلیغات',
    currency: 'IRR',
    utm_source: 'sweep',
  });
  const adSet = await add('mktg.ad_set', {
    ...placed,
    ad_account_id: adAccount,
    external_id: 'sweep-set',
    name: 'مجموعهٔ تبلیغ',
  });
  return { adAccount, adSet };
}
