-- 0109 — product lines on a deal (T-554, SALE-011; owner 2026-12-16: lines from the products read
-- from the ERP, ERP price + a discount percent per line, the deal amount = the lines' total, VAT
-- computed in Lavin). One set per deal (the deal itself lives in Corteza): its `version` guards
-- concurrent edits (If-Match) and `net_total` (after discounts, before VAT) is what the worker
-- copies to the deal's amount. A save replaces the whole set; every line keeps the product's name,
-- code, unit, price and currency as they were when the line was added.
CREATE TABLE sale.deal_line_set (
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  deal_id    uuid NOT NULL,
  version    integer NOT NULL CHECK (version > 0),
  currency   text CHECK (char_length(currency) BETWEEN 1 AND 20),
  net_total  numeric(22, 2) NOT NULL CHECK (net_total >= 0),
  updated_by uuid REFERENCES orgs.user_profile(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, deal_id)
);

CREATE TABLE sale.deal_line (
  tenant_id        uuid NOT NULL,
  deal_id          uuid NOT NULL,
  line_no          integer NOT NULL CHECK (line_no BETWEEN 1 AND 200),
  -- The ERP's product id (`sale.erp_record.external_id` of entity `product`).
  product_id       text NOT NULL CHECK (char_length(product_id) BETWEEN 1 AND 500),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 500),
  code             text CHECK (char_length(code) <= 500),
  unit             text CHECK (char_length(unit) <= 500),
  quantity         numeric(18, 3) NOT NULL CHECK (quantity > 0),
  unit_price       numeric(22, 2) NOT NULL CHECK (unit_price >= 0),
  discount_percent numeric(5, 2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  PRIMARY KEY (tenant_id, deal_id, line_no),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES sale.deal_line_set (tenant_id, deal_id)
    ON DELETE CASCADE
);
