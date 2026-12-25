LOCK TABLE products, product_images IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
-- The queue is empty after every commit. Crash recovery can discard its uncommitted contents.
CREATE UNLOGGED TABLE product_archive_version_pending (
  transaction_id bigint NOT NULL,
  product_ids text[] NOT NULL
);
--> statement-breakpoint
CREATE INDEX product_archive_version_pending_transaction ON product_archive_version_pending (transaction_id);
--> statement-breakpoint
CREATE UNIQUE INDEX product_archive_version_pending_single_key
  ON product_archive_version_pending (transaction_id, (product_ids[1])) NULLS NOT DISTINCT
  WHERE cardinality(product_ids) <= 1;
--> statement-breakpoint
CREATE FUNCTION record_product_archive_versions(product_keys text[]) RETURNS void LANGUAGE plpgsql AS $record$
DECLARE
  change_transaction bigint := txid_current();
  locked_keys text[];
BEGIN
  SELECT ARRAY(
    SELECT p.id FROM products p WHERE p.id = ANY(product_keys)
    ORDER BY p.id FOR NO KEY UPDATE
  ) INTO locked_keys;

  -- Read history and images after obtaining the locks so concurrent image writers
  -- that committed while this capture waited are visible at READ COMMITTED.
  WITH snapshots AS MATERIALIZED (
    SELECT p.id, preceding.version, preceding.snapshot AS previous_snapshot, product_archive_snapshot(p) AS snapshot
    FROM unnest(locked_keys) AS locked(id)
    JOIN products p ON p.id = locked.id
    LEFT JOIN LATERAL (
      SELECT v.version, v.transaction_id, v.snapshot
      FROM product_archive_versions v
      WHERE v.product_id = p.id
      ORDER BY v.version DESC LIMIT 1
    ) preceding ON true
    WHERE preceding.transaction_id IS DISTINCT FROM change_transaction
  ), changes AS MATERIALIZED (
    SELECT id, version, snapshot FROM snapshots WHERE previous_snapshot IS DISTINCT FROM snapshot
  ), version_context AS MATERIALIZED (
    SELECT NULLIF(current_setting('shinemage.product_archive_version', true), '')::jsonb AS value
  )
  INSERT INTO product_archive_versions (
    product_id, version, created_at, actor_id, actor_name, source, restored_from, transaction_id, snapshot, workbook_receipt_id
  )
  SELECT id, COALESCE(version, 0) + 1,
    COALESCE(((SELECT value FROM version_context) ->> 'at')::timestamptz, statement_timestamp()),
    (SELECT value FROM version_context) ->> 'actorId', (SELECT value FROM version_context) ->> 'actorName',
    COALESCE((SELECT value FROM version_context) ->> 'source', CASE WHEN version IS NULL THEN 'baseline' ELSE 'manual' END),
    ((SELECT value FROM version_context) ->> 'restoredFrom')::integer, change_transaction, snapshot,
    (SELECT value FROM version_context) ->> 'workbookReceiptId'
  FROM changes;
END;
$record$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION record_product_archive_version(product_key text) RETURNS void LANGUAGE sql AS $record$
  SELECT record_product_archive_versions(ARRAY[product_key]);
$record$;
--> statement-breakpoint
CREATE FUNCTION queue_product_archive_version_updates() RETURNS trigger LANGUAGE plpgsql AS $queue$
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    INSERT INTO product_archive_version_pending VALUES (txid_current(), ARRAY[NEW.id]) ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO product_archive_version_pending
      SELECT txid_current(), ARRAY[NEW.product_id]
      UNION ALL
      SELECT txid_current(), ARRAY[OLD.product_id] WHERE OLD.product_id <> NEW.product_id
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$queue$;
--> statement-breakpoint
CREATE FUNCTION queue_product_archive_version_changes() RETURNS trigger LANGUAGE plpgsql AS $queue$
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    INSERT INTO product_archive_version_pending
    SELECT txid_current(), array_agg(id) FROM changed_rows HAVING count(*) > 0
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO product_archive_version_pending
    SELECT txid_current(), array_agg(DISTINCT product_id) FROM changed_rows WHERE hidden_at IS NULL HAVING count(*) > 0
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$queue$;
--> statement-breakpoint
CREATE FUNCTION schedule_product_archive_version_capture() RETURNS trigger LANGUAGE plpgsql AS $schedule$
BEGIN
  -- The empty key set schedules one deferred drain for all product keys in this transaction.
  INSERT INTO product_archive_version_pending (transaction_id, product_ids)
    SELECT txid_current(), ARRAY[]::text[]
    WHERE EXISTS (SELECT 1 FROM product_archive_version_pending WHERE transaction_id = txid_current())
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$schedule$;
--> statement-breakpoint
CREATE FUNCTION capture_pending_product_archive_versions() RETURNS trigger LANGUAGE plpgsql AS $capture$
DECLARE
  product_keys text[];
BEGIN
  WITH pending AS (
    DELETE FROM product_archive_version_pending WHERE transaction_id = NEW.transaction_id RETURNING product_ids
  )
  SELECT ARRAY(SELECT DISTINCT unnest(product_ids) FROM pending) INTO product_keys;
  PERFORM record_product_archive_versions(product_keys);
  RETURN NULL;
END;
$capture$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_archive_version_capture AFTER INSERT ON product_archive_version_pending
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cardinality(NEW.product_ids) = 0)
  EXECUTE FUNCTION capture_pending_product_archive_versions();
--> statement-breakpoint
DROP TRIGGER product_archive_version_insert ON products;
--> statement-breakpoint
DROP TRIGGER product_archive_version_update ON products;
--> statement-breakpoint
DROP TRIGGER product_archive_version_image_insert ON product_images;
--> statement-breakpoint
DROP TRIGGER product_archive_version_image_update ON product_images;
--> statement-breakpoint
DROP TRIGGER product_archive_version_image_delete ON product_images;
--> statement-breakpoint
DROP FUNCTION capture_product_archive_version();
--> statement-breakpoint
CREATE TRIGGER product_archive_version_insert AFTER INSERT ON products
  REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT
  EXECUTE FUNCTION queue_product_archive_version_changes();
--> statement-breakpoint
CREATE TRIGGER product_archive_version_update AFTER UPDATE ON products
  FOR EACH ROW
  WHEN ((OLD.sku_name, OLD.barcode_raw, OLD.filing_name, OLD.filing_no, OLD.product_line, OLD.net_content, OLD.case_pack, OLD.outer_size)
    IS DISTINCT FROM (NEW.sku_name, NEW.barcode_raw, NEW.filing_name, NEW.filing_no, NEW.product_line, NEW.net_content, NEW.case_pack, NEW.outer_size))
  EXECUTE FUNCTION queue_product_archive_version_updates();
--> statement-breakpoint
CREATE TRIGGER product_archive_version_image_insert AFTER INSERT ON product_images
  REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT
  EXECUTE FUNCTION queue_product_archive_version_changes();
--> statement-breakpoint
CREATE TRIGGER product_archive_version_image_update AFTER UPDATE ON product_images
  FOR EACH ROW
  WHEN ((OLD.hidden_at IS NULL OR NEW.hidden_at IS NULL) AND
    (OLD.product_id, OLD.slot, OLD."order", OLD.file_id, OLD.hidden_at) IS DISTINCT FROM
    (NEW.product_id, NEW.slot, NEW."order", NEW.file_id, NEW.hidden_at))
  EXECUTE FUNCTION queue_product_archive_version_updates();
--> statement-breakpoint
CREATE TRIGGER product_archive_version_image_delete AFTER DELETE ON product_images
  REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT
  EXECUTE FUNCTION queue_product_archive_version_changes();
--> statement-breakpoint
CREATE TRIGGER product_archive_version_schedule AFTER INSERT OR UPDATE ON products
  FOR EACH STATEMENT EXECUTE FUNCTION schedule_product_archive_version_capture();
--> statement-breakpoint
CREATE TRIGGER product_archive_version_schedule AFTER INSERT OR UPDATE OR DELETE ON product_images
  FOR EACH STATEMENT EXECUTE FUNCTION schedule_product_archive_version_capture();
