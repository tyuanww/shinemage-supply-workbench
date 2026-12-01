-- Run on a fresh synthetic database after frontend-closeout.sql and home-risk-inbox.sql.
\set ON_ERROR_STOP on
BEGIN;

DO $check$
BEGIN
  IF current_database() !~ '^sw_perf_[a-z0-9_]+$'
     OR NOT EXISTS (SELECT 1 FROM order_lines WHERE id = 'inbox-risk-split' AND qty_ordered = 1000)
     OR NOT EXISTS (SELECT 1 FROM products WHERE id = 'ui-demo-cleanser-channel') THEN
    RAISE EXCEPTION '需要已载入合成产品及分批订单的专用 sw_perf_* 数据库';
  END IF;
END
$check$;

UPDATE order_lines SET barcode_raw = '2099000000101-1' WHERE id = 'inbox-risk-split';
CREATE TEMP TABLE unrelated_products ON COMMIT DROP AS
SELECT n, '79999999' || lpad(n::text, 5, '0') AS barcode
FROM generate_series(1, 100) AS n;
INSERT INTO products (id, created_at, updated_at, barcode_raw, barcode_base, sku_name, product_line, field_sources)
SELECT 'z-perf-product-' || n, now(), now(), barcode, barcode, '合成历史产品 ' || n, '历史样本', '{}'
FROM unrelated_products;

CREATE TEMP TABLE unrelated_orders ON COMMIT DROP AS
SELECT seq, 'z-perf-history-' || seq AS id, prod.barcode, '合成历史产品 ' || prod.n AS name,
       'PERF-STOCK-' || prod.n AS code
FROM generate_series(1, :history_rows) AS seq
JOIN unrelated_products prod ON prod.n = 1 + (seq - 1) % 100;

INSERT INTO purchase_orders (id, created_at, updated_at, po_raw, po_format, related_po_raws, lane)
SELECT id, now(), now(), 'PERF-PO-' || seq, 'OTHER', ARRAY[]::text[], 'finished' FROM unrelated_orders;
INSERT INTO order_lines (id, created_at, updated_at, purchase_order_id, lane, barcode_raw, name_raw,
                         qty_ordered, unit, origin, current_snapshot_id, missing_in_latest_import,
                         latest_import_presence, stage, stage_changed_at)
SELECT id, now(), now(), id, 'finished', barcode, name, 100, '件', 'import_po_master', id,
       false, 'present', 'done', now()
FROM unrelated_orders;

INSERT INTO import_rows (id, import_batch_id, sheet_name, row_no, raw, parsed, issues, action, target_id)
SELECT id, 'inbox-risk-import', '历史样本', seq, '{}', '{}', '[]', 'create', id FROM unrelated_orders;
INSERT INTO order_line_snapshots (id, order_line_id, import_batch_id, import_row_id, data)
SELECT id, id, 'inbox-risk-import', id, '{"statusReported":{"value":"已完成"}}' FROM unrelated_orders;
INSERT INTO factory_stock_rows (id, import_batch_id, factory_party_id, sheet_name, row_no, raw, fingerprint,
                                link_status, created_at, updated_at, item_code_norm, item_code_raw, name_raw, qty_on_hand)
SELECT id, 'ui-demo-stock-batch', 'ui-demo-factory', '历史库存', seq, '{}', id,
       'manual', now(), now(), code, code, name, 100 FROM unrelated_orders;
INSERT INTO factory_in_transit_rows (id, import_batch_id, factory_party_id, sheet_name, row_no, raw, fingerprint,
                                     link_status, created_at, updated_at, barcode_raw, name_raw, qty_required)
SELECT id, 'ui-demo-stock-batch', 'ui-demo-factory', '历史在途', seq, '{}', id,
       'manual', now(), now(), barcode, name, 100 FROM unrelated_orders;
-- Keep the active workload fixed when historical volume changes.
CREATE TEMP TABLE active_orders ON COMMIT DROP AS
SELECT n, 'z-perf-active-' || n AS id, '79999999' || lpad((1 + (n - 1) % 100)::text, 5, '0') AS barcode,
       (now() AT TIME ZONE 'Asia/Shanghai')::date + CASE WHEN n <= 16 THEN -1 ELSE 30 + n % 10 END AS due
FROM generate_series(1, 240) AS n;
INSERT INTO purchase_orders (id, created_at, updated_at, po_raw, po_format, related_po_raws, lane)
SELECT id, now(), now(), 'PERF-ACTIVE-' || n, 'OTHER', ARRAY[]::text[], 'finished' FROM active_orders;
INSERT INTO order_lines (id, created_at, updated_at, purchase_order_id, lane, barcode_raw, name_raw,
                         qty_ordered, unit, buyer_user_id, receiver_party_id, origin, missing_in_latest_import,
                         latest_import_presence, stage, stage_changed_at, next_due_batch_id, next_due_date)
SELECT id, now(), now(), id, 'finished', barcode, '合成在采产品 ' || n, 100, '件',
       '0199f0a0-0000-7000-8000-000000000003', '0199f0a0-0000-7000-8000-000000000010',
       'manual', false, 'not_applicable', 'awaiting_shipment', now(), id, due FROM active_orders;
INSERT INTO delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit,
                              receiver_party_id, date_buyer_confirmed, date_factory_required,
                              first_confirmed_date, status, status_changed_at, origin)
SELECT id, now(), now(), id, 1, 100, '件', '0199f0a0-0000-7000-8000-000000000010',
       due, due, due, 'confirmed', now(), 'manual' FROM active_orders;
COMMIT;
ANALYZE;
