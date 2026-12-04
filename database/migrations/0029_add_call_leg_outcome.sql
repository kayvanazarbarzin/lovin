-- T-214 (PRD §9.3, CTI-003): per-leg outcome for transfers between extensions and missed calls.
-- `disposition` comes from the PBX's dial result of that leg; `answered_at` is when it started
-- talking (dial answered or joined a bridge). Both are set once and never change afterwards.
ALTER TABLE call.leg
  ADD COLUMN answered_at timestamptz,
  ADD COLUMN disposition text CHECK (disposition IN ('answered','missed','busy','failed'));
