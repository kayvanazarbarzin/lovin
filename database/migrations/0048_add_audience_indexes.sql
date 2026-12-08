-- 0048 — indexes for the shared audience statement (T-322): a segment preview judges every matching
-- contact, looking up their newest marketing consent and linked channel identity by CRM contact.
CREATE INDEX consent_by_contact ON cust.consent (tenant_id, crm_contact_id, purpose, channel, recorded_at DESC)
  WHERE crm_contact_id IS NOT NULL;
CREATE INDEX identity_by_contact ON cust.identity (tenant_id, crm_contact_id, identity_type)
  WHERE unlinked_at IS NULL;
