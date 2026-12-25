CREATE INDEX "exceptions_open_actor" ON "exceptions" ("opened_by") WHERE "status" = 'open';
--> statement-breakpoint
CREATE INDEX "follow_ups_batch_history" ON "follow_ups" ("batch_id", "created_at" DESC, "id" DESC) WHERE "batch_id" IS NOT NULL;
