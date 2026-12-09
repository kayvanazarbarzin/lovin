-- 0057 — analytics data model (T-328, ADR-008 §3, E16.F1): materialized views in the schema of the
-- data they summarise. Each row keeps tenant, business unit, team and owner so reports apply
-- `scopeFilter`. The worker refreshes them CONCURRENTLY (reads are never blocked) on a schedule
-- and, debounced, after lead and campaign changes.

-- When Corteza created the record; the projector writes it from now on. Rows projected before
-- this migration get it at their next change; until then the views fall back to `changed_at`.
ALTER TABLE sale.crm_record ADD COLUMN created_at timestamptz;

-- Lead funnel and lead source: leads per tenant-local day of creation and per business unit,
-- team, owner, campaign, channel (UTM source, else the lead source), source and status.
CREATE MATERIALIZED VIEW sale.lead_daily AS
SELECT r.tenant_id,
       t.business_unit_id,
       r.team_id,
       r.owner_user_id,
       (coalesce(r.created_at, r.changed_at) AT TIME ZONE tn.timezone)::date AS day,
       CASE WHEN r.fields ->> 'campaign_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (r.fields ->> 'campaign_id')::uuid END AS campaign_id,
       coalesce(nullif(lower(btrim(r.fields ->> 'utm_source')), ''),
                nullif(r.fields ->> 'source', ''), 'unknown') AS channel,
       coalesce(nullif(r.fields ->> 'source', ''), 'unknown') AS source,
       coalesce(nullif(r.fields ->> 'status', ''), 'new') AS status,
       count(*)::bigint AS leads
  FROM sale.crm_record r
  JOIN orgs.tenant tn ON tn.id = r.tenant_id
  LEFT JOIN orgs.team t ON t.id = r.team_id
 WHERE r.entity = 'lead' AND NOT r.deleted
 GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9;
-- CONCURRENTLY needs a unique index on plain columns covering every row (business unit follows
-- the team, so it is not part of the key).
CREATE UNIQUE INDEX lead_daily_key ON sale.lead_daily
  (tenant_id, day, team_id, owner_user_id, campaign_id, channel, source, status) NULLS NOT DISTINCT;

-- Campaign touch facts: one row per lead record that names an existing campaign, with its UTM and
-- the time of the touch. A lead merged into another counts as a touch of the kept lead, so
-- first/last-touch attribution sees every campaign that brought the person in. Scope columns are
-- the campaign's.
CREATE MATERIALIZED VIEW mktg.campaign_touch AS
SELECT r.tenant_id,
       c.business_unit_id,
       c.team_id,
       c.owner_id,
       c.id AS campaign_id,
       r.record_id AS touch_record_id,
       coalesce(m.kept_record_id, r.record_id) AS lead_record_id,
       coalesce(r.created_at, r.changed_at) AS touched_at,
       nullif(lower(btrim(r.fields ->> 'utm_source')), '') AS utm_source,
       nullif(lower(btrim(r.fields ->> 'utm_medium')), '') AS utm_medium,
       nullif(lower(btrim(r.fields ->> 'utm_campaign')), '') AS utm_campaign,
       nullif(lower(btrim(r.fields ->> 'utm_content')), '') AS utm_content
  FROM sale.crm_record r
  JOIN mktg.campaign c ON c.tenant_id = r.tenant_id AND c.id::text = lower(r.fields ->> 'campaign_id')
  LEFT JOIN LATERAL (
    SELECT lm.kept_record_id FROM sale.lead_merge lm
     WHERE lm.tenant_id = r.tenant_id AND lm.status = 'merged'
       AND r.record_id = ANY (lm.merged_record_ids)
     ORDER BY lm.created_at DESC LIMIT 1) m ON true
 WHERE r.entity = 'lead' AND (NOT r.deleted OR m.kept_record_id IS NOT NULL);
CREATE UNIQUE INDEX campaign_touch_key ON mktg.campaign_touch (tenant_id, touch_record_id);
CREATE INDEX campaign_touch_campaign_idx ON mktg.campaign_touch (tenant_id, campaign_id, touched_at);
CREATE INDEX campaign_touch_lead_idx ON mktg.campaign_touch (tenant_id, lead_record_id, touched_at);

-- Only the owner may refresh a materialized view (Postgres 16), so the app role refreshes
-- through these functions; CONCURRENTLY keeps the old rows readable during the refresh.
CREATE FUNCTION sale.refresh_analytics() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY sale.lead_daily;
END $$;

CREATE FUNCTION mktg.refresh_analytics() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY mktg.campaign_touch;
END $$;

REVOKE ALL ON FUNCTION sale.refresh_analytics() FROM PUBLIC;
REVOKE ALL ON FUNCTION mktg.refresh_analytics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sale.refresh_analytics() TO lavin_app;
GRANT EXECUTE ON FUNCTION mktg.refresh_analytics() TO lavin_app;

-- Read-only for the app.
REVOKE ALL ON sale.lead_daily, mktg.campaign_touch FROM lavin_app;
GRANT SELECT ON sale.lead_daily, mktg.campaign_touch TO lavin_app;
