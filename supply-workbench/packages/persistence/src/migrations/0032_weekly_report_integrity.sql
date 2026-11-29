LOCK TABLE "weekly_reports" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
WITH current_versions AS (
  SELECT "id", first_value("id") OVER (
    PARTITION BY "week_start" ORDER BY "generated_at" DESC, "created_at" DESC, "id" DESC
  ) AS "current_id"
  FROM "weekly_reports"
  WHERE "superseded_by" IS NULL
)
UPDATE "weekly_reports" AS report
SET "superseded_by" = versions."current_id"
FROM current_versions AS versions
WHERE report."id" = versions."id" AND report."id" <> versions."current_id";
--> statement-breakpoint
WITH export_sources AS (
  SELECT "id",
    CASE WHEN jsonb_typeof("data"->'exports') = 'array' THEN "data"->'exports' ELSE '[]'::jsonb END AS embedded,
    CASE WHEN jsonb_typeof("exports") = 'array' THEN "exports" ELSE '[]'::jsonb END AS top_level
  FROM "weekly_reports"
)
UPDATE "weekly_reports" AS report
SET "exports" = sources.embedded || coalesce((
  SELECT jsonb_agg(entry ORDER BY position)
  FROM jsonb_array_elements(sources.top_level) WITH ORDINALITY AS records(entry, position)
  WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(sources.embedded) AS previous(value) WHERE previous.value = entry)
), '[]'::jsonb),
"data" = CASE WHEN jsonb_typeof(report."data") = 'object' THEN report."data" - 'exports' ELSE report."data" END
FROM export_sources AS sources
WHERE report."id" = sources."id";
--> statement-breakpoint
CREATE UNIQUE INDEX "weekly_reports_one_current_per_week" ON "weekly_reports" ("week_start") WHERE "superseded_by" IS NULL;
--> statement-breakpoint
CREATE INDEX "weekly_reports_history" ON "weekly_reports" ("generated_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "weekly_reports_export_files" ON "weekly_reports" USING gin ("exports" jsonb_path_ops);
