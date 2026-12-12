-- 0081 — lead cohorts can be exported as CSV through the report export job (T-507, SALE-010).
ALTER TABLE sale.report_export DROP CONSTRAINT report_export_report_check;
ALTER TABLE sale.report_export ADD CONSTRAINT report_export_report_check
  CHECK (report IN ('leads', 'deals', 'funnel', 'sources', 'campaigns', 'velocity',
                    'loss_reasons', 'agents', 'forecast', 'cohort'));
