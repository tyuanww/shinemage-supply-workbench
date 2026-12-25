BEGIN;
INSERT INTO users (id, created_at, updated_at, name, roles, active)
VALUES ('recovery-buyer', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', '合成采购员', ARRAY['buyer'], true);

INSERT INTO parties (id, created_at, updated_at, display_name, is_supplier, is_factory, is_own_warehouse)
VALUES
  ('recovery-supplier', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', '测试成品供应商 A', true, false, false),
  ('recovery-factory', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', '合成收货工厂', false, true, false);

INSERT INTO stored_files (id, created_at, updated_at, sha256, original_name, size, mime, stored_path, uploaded_by)
VALUES
  (:'workbook', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', :'workbook', 'po-master-procurement.xlsx', :workbook_size,
   'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', :'workbook', 'recovery-buyer'),
  (:'note', '2026-11-21T00:00:00Z', '2026-11-21T00:00:00Z', :'note', 'recovery-note.png', :note_size,
   'image/png', :'note', 'recovery-buyer');

INSERT INTO import_batches (id, created_at, updated_at, file_id, template, status, file_meta, stats, decisions, created_by, committed_by, committed_at)
SELECT id, published_at, published_at, :'workbook', 'po-master-v1', 'committed',
  jsonb_build_object('bytes', :workbook_size), '{}', '{}', 'recovery-buyer', 'recovery-buyer', published_at
FROM (VALUES ('recovery-original', '2026-11-20T00:00:00Z'::timestamptz),
             ('recovery-latest', '2026-11-21T00:00:00Z'::timestamptz)) AS publication(id, published_at);

INSERT INTO purchase_orders (id, created_at, updated_at, po_raw, po_norm, po_format, related_po_raws, supplier_party_id, supplier_raw, lane, oa_demand_ref)
VALUES ('recovery-order', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', 'PO20261117009001', 'PO20261117009001',
  'PO14', '{}', 'recovery-supplier', '测试成品供应商 A', 'finished', 'XPKA(CN)9901');

INSERT INTO order_lines (id, created_at, updated_at, purchase_order_id, lane, name_raw, qty_ordered,
  buyer_user_id, barcode_raw, origin, current_snapshot_id, candidate_key, missing_in_latest_import, latest_import_presence,
  stage, stage_changed_at, next_due_batch_id, next_due_date)
VALUES ('recovery-line', '2026-11-20T00:00:00Z', '2026-11-21T00:00:00Z', 'recovery-order', 'finished', '测试成品水', 100000,
  'recovery-buyer', '9900000000001', 'import_po_master', 'recovery-snapshot', 'recovery-candidate', false, 'present', 'awaiting_shipment', '2026-11-21T00:00:00Z',
  'recovery-batch', '2026-11-30');

INSERT INTO import_rows (id, import_batch_id, sheet_name, row_no, raw, parsed, issues, action, target_id)
VALUES
  ('recovery-original-row', 'recovery-original', '采购订单总表', 2, '{"采购订单号":"PO20261117009001"}', '{}', '[]', 'insert', 'recovery-line'),
  ('recovery-latest-row', 'recovery-latest', '采购订单总表', 2, '{"采购订单号":"PO20261117009001"}', '{}', '[]', 'update', 'recovery-line');

INSERT INTO order_line_snapshots (id, order_line_id, import_batch_id, import_row_id, data)
VALUES ('recovery-snapshot', 'recovery-line', 'recovery-latest', 'recovery-latest-row', '{"nameRaw":"测试成品水","qtyOrdered":100000}');

INSERT INTO delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, receiver_party_id,
  date_buyer_confirmed, first_confirmed_date, confirmed_by, confirmed_at, status, status_changed_at, origin)
VALUES ('recovery-batch', '2026-11-21T00:00:00Z', '2026-11-21T00:00:00Z', 'recovery-line', 1, 120, 'recovery-factory',
  '2026-11-30', '2026-11-30', 'recovery-buyer', '2026-11-21T00:00:00Z', 'confirmed', '2026-11-21T00:00:00Z', 'manual');

INSERT INTO delivery_notes (id, created_at, updated_at, batch_id, status, returned_on, file_id, created_by)
VALUES ('recovery-note', '2026-11-21T00:00:00Z', '2026-11-21T00:00:00Z', 'recovery-batch',
  'returned', '2026-11-21', :'note', 'recovery-buyer');

INSERT INTO products (id, created_at, updated_at, barcode_raw, barcode_base, sku_name, field_sources)
VALUES ('recovery-product', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', '9900000000001', '9900000000001', '合成原版', '{}');

INSERT INTO product_images (id, product_id, slot, file_id, "order", source)
VALUES ('recovery-image', 'recovery-product', 'inner', :'note', 1, 'manual');

INSERT INTO audit_log (id, actor_user_id, action, entity, entity_id, after, at)
VALUES ('recovery-audit', 'recovery-buyer', 'create', 'delivery_batch', 'recovery-batch',
  '{"dateBuyerConfirmed":"2026-11-30"}', '2026-11-21T00:00:00Z');
COMMIT;
