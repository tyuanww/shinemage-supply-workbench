LOCK TABLE products, product_images IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE product_archive_versions (
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz NOT NULL,
  actor_id text,
  actor_name text,
  source text NOT NULL CHECK (source IN ('baseline', 'manual', 'excel', 'restore', 'import')),
  restored_from integer,
  transaction_id bigint NOT NULL,
  snapshot jsonb NOT NULL,
  PRIMARY KEY (product_id, version),
  FOREIGN KEY (product_id, restored_from) REFERENCES product_archive_versions(product_id, version),
  CHECK ((source = 'restore') = (restored_from IS NOT NULL) AND (restored_from IS NULL OR restored_from < version))
);
--> statement-breakpoint
CREATE INDEX product_images_version_snapshot ON product_images (product_id, slot, "order", id)
  WHERE hidden_at IS NULL AND slot IN ('inner', 'outer');
--> statement-breakpoint
CREATE FUNCTION product_archive_snapshot(p products) RETURNS jsonb LANGUAGE sql STABLE AS $snapshot$
  SELECT jsonb_build_object(
    'skuName', p.sku_name, 'barcodeRaw', p.barcode_raw,
    'filingName', p.filing_name, 'filingNo', p.filing_no, 'productLine', p.product_line,
    'netContent', p.net_content, 'casePack', p.case_pack, 'outerSize', p.outer_size,
    'images', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', i.id, 'slot', i.slot, 'order', i."order", 'fileId', i.file_id)
        ORDER BY i.slot, i."order", i.id)
      FROM product_images i
      WHERE i.product_id = p.id AND i.hidden_at IS NULL AND i.slot IN ('inner', 'outer')
    ), '[]'::jsonb)
  );
$snapshot$;
--> statement-breakpoint
INSERT INTO product_archive_versions (product_id, version, created_at, source, transaction_id, snapshot)
SELECT p.id, 1, statement_timestamp(), 'baseline', txid_current(), product_archive_snapshot(p)
FROM products p;
--> statement-breakpoint
CREATE FUNCTION record_product_archive_version(product_key text) RETURNS void LANGUAGE plpgsql AS $record$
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
  INSERT INTO product_archive_versions (product_id, version, created_at, actor_id, actor_name, source, restored_from, transaction_id, snapshot)
  VALUES (product_key, COALESCE(preceding.version, 0) + 1, COALESCE((context ->> 'at')::timestamptz, statement_timestamp()),
    context ->> 'actorId', context ->> 'actorName',
    COALESCE(context ->> 'source', CASE WHEN preceding.version IS NULL THEN 'baseline' ELSE 'manual' END),
    (context ->> 'restoredFrom')::integer, txid_current(), next_snapshot);
END;
$record$;
--> statement-breakpoint
CREATE FUNCTION capture_product_archive_version() RETURNS trigger LANGUAGE plpgsql AS $capture$
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    PERFORM record_product_archive_version(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM record_product_archive_version(OLD.product_id);
  ELSE
    PERFORM record_product_archive_version(NEW.product_id);
    IF TG_OP = 'UPDATE' AND OLD.product_id <> NEW.product_id THEN
      PERFORM record_product_archive_version(OLD.product_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$capture$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_archive_version_insert AFTER INSERT ON products
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION capture_product_archive_version();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_archive_version_update AFTER UPDATE ON products
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD.sku_name, OLD.barcode_raw, OLD.filing_name, OLD.filing_no, OLD.product_line, OLD.net_content, OLD.case_pack, OLD.outer_size)
    IS DISTINCT FROM (NEW.sku_name, NEW.barcode_raw, NEW.filing_name, NEW.filing_no, NEW.product_line, NEW.net_content, NEW.case_pack, NEW.outer_size))
  EXECUTE FUNCTION capture_product_archive_version();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_archive_version_image_insert AFTER INSERT ON product_images
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.hidden_at IS NULL) EXECUTE FUNCTION capture_product_archive_version();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_archive_version_image_update AFTER UPDATE ON product_images
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD.hidden_at IS NULL OR NEW.hidden_at IS NULL) AND
    (OLD.product_id, OLD.slot, OLD."order", OLD.file_id, OLD.hidden_at) IS DISTINCT FROM
    (NEW.product_id, NEW.slot, NEW."order", NEW.file_id, NEW.hidden_at))
  EXECUTE FUNCTION capture_product_archive_version();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_archive_version_image_delete AFTER DELETE ON product_images
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.hidden_at IS NULL) EXECUTE FUNCTION capture_product_archive_version();
