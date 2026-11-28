-- 0009 — `sale.deal`: typed columns of the deal projection for the sales reports (SALE-009, T-111).
-- A plain view, not a materialized one: reports aggregate per request inside the caller's scope,
-- so there is nothing to refresh and no figure is older than the projection itself.
CREATE VIEW sale.deal AS
SELECT tenant_id,
       record_id,
       team_id,
       owner_user_id,
       fields->>'pipeline_key' AS pipeline_key,
       CASE WHEN jsonb_typeof(fields->'pipeline_version') = 'number'
            THEN (fields->>'pipeline_version')::numeric::integer ELSE 0 END AS pipeline_version,
       coalesce(fields->>'stage', '') AS stage,
       CASE WHEN jsonb_typeof(fields->'amount') = 'number'
            THEN (fields->>'amount')::numeric END AS amount,
       nullif(fields->>'lost_reason', '') AS lost_reason,
       changed_at
  FROM sale.crm_record
 WHERE entity = 'deal' AND NOT deleted;

-- Read-only for the app: the projector writes sale.crm_record, never this view.
GRANT SELECT ON sale.deal TO lavin_app;
REVOKE INSERT, UPDATE, DELETE ON sale.deal FROM lavin_app;
