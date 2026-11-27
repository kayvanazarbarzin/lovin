-- Assign sequence numbers after the tenant lock so sequence and commit order agree.
CREATE INDEX audit_event_tenant_seq ON logs.audit_event (tenant_id, seq DESC);

CREATE FUNCTION logs.audit_hash(entry logs.audit_event) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog SET timezone = 'UTC' SET bytea_output = 'hex'
SET datestyle = 'ISO, YMD' AS $$
  SELECT public.digest(convert_to((to_jsonb(entry) - 'hash')::text, 'UTF8'), 'sha256')
$$;

CREATE FUNCTION logs.link_audit_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('logs.audit_event:' || NEW.tenant_id::text, 0));
  NEW.seq := nextval('logs.audit_event_seq_seq');
  SELECT hash INTO NEW.prev_hash FROM logs.audit_event
    WHERE tenant_id = NEW.tenant_id ORDER BY seq DESC LIMIT 1;
  NEW.hash := logs.audit_hash(NEW);
  RETURN NEW;
END $$;

ALTER TABLE logs.audit_event ALTER COLUMN seq DROP DEFAULT;
CREATE TRIGGER audit_event_link BEFORE INSERT ON logs.audit_event
  FOR EACH ROW EXECUTE FUNCTION logs.link_audit_event();
