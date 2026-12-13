-- T-547 (ADR-012 §2 UI slots): where the browser reaches a plugin's pages. `ui_origin` is the
-- plugin's own origin (scheme, host and optional port; no path), set by the operator with
-- `pnpm plugin:install --ui-origin`; `ui_port` is the host port (127.0.0.1 only) on which the
-- plugin's proxy serves those pages, for the operator's TLS reverse proxy to forward that hostname
-- to. Both are null for a plugin without slots.
ALTER TABLE conf.plugin
  ADD COLUMN ui_origin text CHECK (ui_origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  ADD COLUMN ui_port int UNIQUE CHECK (ui_port BETWEEN 1024 AND 65535),
  ADD CHECK ((ui_origin IS NULL) = (ui_port IS NULL));
