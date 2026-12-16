-- 0110 — writes to the ERP after an approval (T-553, SALE-011; owner 2026-12-16: a «send to ERP»
-- button on a won deal; a person with `sales.erp_write.approve` who is not the requester approves;
-- the worker then creates the customer when it has no ERP id and a proforma from the deal's lines,
-- once). A request fixes what will be sent (`payload`: the contact, the lines, the totals) and who
-- may approve it (the deal's team, unit and owner when it was asked). A failed or rejected request
-- stays as it is: sending again needs a new request and a new approval. A deal has at most one
-- request that is open (pending, approved or sending) or sent, so it reaches the ERP only once.
CREATE TABLE sale.erp_write (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES orgs.tenant(id),
  deal_id             uuid NOT NULL,
  status              text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'approved', 'rejected', 'sending', 'sent', 'failed')),
  team_id             uuid,
  business_unit_id    uuid,
  owner_user_id       uuid,
  payload             jsonb NOT NULL,
  requested_by        uuid NOT NULL REFERENCES orgs.user_profile(id),
  requested_at        timestamptz NOT NULL DEFAULT now(),
  decided_by          uuid REFERENCES orgs.user_profile(id),
  decided_at          timestamptz,
  reject_reason       text CHECK (char_length(reject_reason) BETWEEN 1 AND 500),
  sent_at             timestamptz,
  -- The ERP's ids and the proforma number people see; `failure` is a short code (http_500 …).
  erp_customer_id     text CHECK (char_length(erp_customer_id) BETWEEN 1 AND 200),
  customer_created    boolean NOT NULL DEFAULT false,
  erp_proforma_id     text CHECK (char_length(erp_proforma_id) BETWEEN 1 AND 200),
  erp_proforma_number text CHECK (char_length(erp_proforma_number) BETWEEN 1 AND 200),
  failure             text CHECK (char_length(failure) BETWEEN 1 AND 40),
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX erp_write_once ON sale.erp_write (tenant_id, deal_id)
  WHERE status IN ('pending', 'approved', 'sending', 'sent');
CREATE INDEX erp_write_deal ON sale.erp_write (tenant_id, deal_id, requested_at DESC);
CREATE INDEX erp_write_queue ON sale.erp_write (decided_at) WHERE status = 'approved';

-- The ERP customer Lavin created for a contact, so the next request reuses it before the next sync
-- reads it back.
CREATE TABLE sale.erp_customer_link (
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  contact_id  uuid NOT NULL,
  external_id text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 200),
  write_id    uuid NOT NULL REFERENCES sale.erp_write(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, contact_id)
);
