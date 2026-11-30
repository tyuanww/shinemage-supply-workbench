\set ON_ERROR_STOP on
BEGIN;

CREATE ROLE supply_report_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA supply_reporting;
CREATE VIEW supply_reporting.weekly_report_summary
WITH (security_barrier = true, security_invoker = false) AS
SELECT
    week_start,
    generated_at,
    CASE WHEN jsonb_typeof(data #> '{report,overview,dueBatches,value}') = 'number'
        THEN (data #> '{report,overview,dueBatches,value}')::numeric END AS due_batches,
    CASE WHEN jsonb_typeof(data #> '{report,overview,overdue,value}') = 'number'
        THEN (data #> '{report,overview,overdue,value}')::numeric END AS overdue_batches
FROM public.weekly_reports
WHERE superseded_by IS NULL;

REVOKE ALL ON SCHEMA supply_reporting FROM PUBLIC;
REVOKE ALL ON supply_reporting.weekly_report_summary FROM PUBLIC;
GRANT USAGE ON SCHEMA supply_reporting TO supply_report_reader;
GRANT SELECT ON supply_reporting.weekly_report_summary TO supply_report_reader;

COMMIT;
