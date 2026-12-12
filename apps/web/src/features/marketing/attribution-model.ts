// Shapes of the ROI report (T-329) and the attribution report (T-506), and the model choice of the
// ROI and campaign pages: first- and last-touch always; linear, time-decay and position-based only
// while `feature.marketing.attribution` is on (the attribution API answers 404 otherwise).
export const BASIC_MODELS = ['first_touch', 'last_touch'] as const;
export const ALL_MODELS = [...BASIC_MODELS, 'linear', 'time_decay', 'position_based'] as const;
export type AttributionModel = (typeof ALL_MODELS)[number];

/** The requested model if offered, else first-touch (the owner's default). */
export function pickModel(requested: unknown, multiTouch: boolean): AttributionModel {
  const offered: readonly string[] = multiTouch ? ALL_MODELS : BASIC_MODELS;
  return typeof requested === 'string' && offered.includes(requested)
    ? (requested as AttributionModel)
    : 'first_touch';
}

export interface RoiFigure {
  value: number | null;
  formula?: string;
  currency?: string;
  deals?: number;
}

export interface RoiCampaign {
  campaign_id: string;
  name: string;
  currency: string;
  leads: RoiFigure;
  converted: RoiFigure;
  conversion_rate: RoiFigure;
  cost?: RoiFigure;
  cost_per_lead?: RoiFigure;
  revenue?: RoiFigure;
  roi?: RoiFigure;
}

export interface RoiReport {
  model: AttributionModel;
  leads_model: 'first_touch' | 'last_touch';
  credits_refreshed_at?: string | null;
  as_of: string;
  campaigns: RoiCampaign[];
  unknown: { leads: RoiFigure; converted: RoiFigure; revenue?: RoiFigure };
}

export const ROI_COLUMNS = [
  'leads',
  'converted',
  'conversion_rate',
  'cost',
  'cost_per_lead',
  'revenue',
  'roi',
] as const;
export type RoiColumn = (typeof ROI_COLUMNS)[number];

/** Money columns show only when some campaign carries them (financial scope, visible amounts). */
export const roiColumns = (report: RoiReport): RoiColumn[] =>
  ROI_COLUMNS.filter((column) => report.campaigns.some((campaign) => campaign[column]));

export interface Credit {
  deals: number;
  touches: number;
  revenue?: number;
}

export interface AttributionCampaign extends Credit {
  campaign_id: string;
  name: string;
  currency: string;
  channels: (Credit & { channel: string })[];
}

export interface AttributionReport {
  model: AttributionModel;
  refreshed_at: string | null;
  lookback_days: number | null;
  half_life_days: number | null;
  campaigns: AttributionCampaign[];
  unattributed?: { deals: number; revenue?: number };
}
