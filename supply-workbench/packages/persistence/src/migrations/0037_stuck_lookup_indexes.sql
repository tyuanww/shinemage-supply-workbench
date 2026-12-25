CREATE INDEX "purchase_orders_supplier_party_id" ON "purchase_orders" ("supplier_party_id") WHERE "supplier_party_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "shipments_active_batch" ON "shipments" ("batch_id") WHERE "voided_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "receipts_active_batch" ON "receipts" ("batch_id") WHERE "voided_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "delivery_notes_active_batch" ON "delivery_notes" ("batch_id") WHERE "voided_at" IS NULL;
