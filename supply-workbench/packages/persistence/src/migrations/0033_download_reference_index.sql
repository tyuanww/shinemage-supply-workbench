CREATE INDEX "delivery_notes_active_file" ON "delivery_notes" ("file_id") WHERE "voided_at" IS NULL AND "file_id" IS NOT NULL;
