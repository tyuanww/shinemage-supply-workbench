ALTER TABLE product_archive_versions
  ADD COLUMN workbook_receipt_id text REFERENCES product_workbook_imports(id) ON DELETE SET NULL,
  ADD CONSTRAINT product_archive_versions_workbook_source_check
    CHECK (workbook_receipt_id IS NULL OR source = 'excel');
--> statement-breakpoint
CREATE INDEX product_archive_versions_workbook_receipt ON product_archive_versions (workbook_receipt_id)
  WHERE workbook_receipt_id IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION record_product_archive_version(product_key text) RETURNS void LANGUAGE plpgsql AS $record$
DECLARE
  preceding product_archive_versions%ROWTYPE;
  next_snapshot jsonb;
  context jsonb;
BEGIN
  PERFORM 1 FROM products WHERE id = product_key FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT * INTO preceding FROM product_archive_versions WHERE product_id = product_key ORDER BY version DESC LIMIT 1;
  IF preceding.transaction_id = txid_current() THEN RETURN; END IF;

  SELECT product_archive_snapshot(p) INTO next_snapshot FROM products p WHERE p.id = product_key;
  IF preceding.snapshot = next_snapshot THEN RETURN; END IF;

  context := NULLIF(current_setting('shinemage.product_archive_version', true), '')::jsonb;
  INSERT INTO product_archive_versions (
    product_id, version, created_at, actor_id, actor_name, source, restored_from, transaction_id, snapshot, workbook_receipt_id
  )
  VALUES (product_key, COALESCE(preceding.version, 0) + 1, COALESCE((context ->> 'at')::timestamptz, statement_timestamp()),
    context ->> 'actorId', context ->> 'actorName',
    COALESCE(context ->> 'source', CASE WHEN preceding.version IS NULL THEN 'baseline' ELSE 'manual' END),
    (context ->> 'restoredFrom')::integer, txid_current(), next_snapshot, context ->> 'workbookReceiptId');
END;
$record$;
