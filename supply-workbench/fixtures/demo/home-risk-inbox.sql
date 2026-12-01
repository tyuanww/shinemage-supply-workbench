BEGIN;

CREATE TEMP TABLE risk_inbox_fixture ON COMMIT DROP AS
SELECT id, po, quantity, seq, (now() AT TIME ZONE 'Asia/Shanghai')::date AS day
FROM (VALUES ('inbox-risk-split', 'SYN-RISK-1000', 1000, 2),
  ('inbox-risk-overdue', 'SYN-RISK-OVERDUE', 100, 1),
  ('inbox-risk-later', 'SYN-RISK-LATER', 700, 1),
  ('inbox-risk-shop', 'SYN-RISK-DIRECT', 100, 1),
  ('inbox-risk-third', 'SYN-RISK-THIRD', 100, 1),
  ('inbox-risk-third-material', 'SYN-RISK-THIRD-MAT', 100, NULL),
  ('inbox-risk-no-batch', 'SYN-RISK-NO-BATCH', 100, NULL)) AS seed(id, po, quantity, seq);

INSERT INTO purchase_orders (id, created_at, updated_at, po_raw, po_norm, po_format, related_po_raws, lane)
SELECT id, now(), now(), po, po, 'OTHER', ARRAY[]::text[],
  CASE WHEN id IN ('inbox-risk-shop', 'inbox-risk-split', 'inbox-risk-third') THEN 'finished' ELSE 'material' END
FROM risk_inbox_fixture;

INSERT INTO order_lines (id, created_at, updated_at, purchase_order_id, lane, name_raw, qty_ordered, unit,
  buyer_user_id, receiver_party_id, origin, missing_in_latest_import, latest_import_presence, stage, stage_changed_at,
  next_due_batch_id, next_due_date)
SELECT id, now(), now(), id, CASE WHEN id IN ('inbox-risk-shop', 'inbox-risk-split', 'inbox-risk-third') THEN 'finished' ELSE 'material' END,
  '合成交期验收 · ' || po, quantity, '件',
  '0199f0a0-0000-7000-8000-000000000002', '0199f0a0-0000-7000-8000-000000000010', 'manual', false,
  'not_applicable', CASE WHEN seq IS NULL THEN 'no_batch' ELSE 'awaiting_shipment' END, now(),
  CASE WHEN seq IS NOT NULL THEN id || ':' || seq END,
  CASE WHEN seq = 2 THEN day + 2 WHEN id = 'inbox-risk-later' THEN day + 1
       WHEN id = 'inbox-risk-third' THEN day WHEN seq = 1 THEN day - 1 END
FROM risk_inbox_fixture;

INSERT INTO delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id,
  date_buyer_confirmed, first_confirmed_date, date_factory_required, status, status_changed_at, origin)
SELECT seed.id || ':' || batch.seq, now(), now(), seed.id, batch.seq, batch.qty, '件',
  '0199f0a0-0000-7000-8000-000000000010',
  seed.day + batch.confirmed, seed.day + batch.confirmed, seed.day + batch.required, batch.status, now(), 'manual'
FROM risk_inbox_fixture seed
JOIN (VALUES
  ('inbox-risk-split', 1, 600, -2, -2, 'received'),
  ('inbox-risk-split', 2, 400, 2, 1, 'confirmed'),
  ('inbox-risk-overdue', 1, 100, -1, -2, 'confirmed'),
  ('inbox-risk-later', 1, 300, 1, 1, 'confirmed'),
  ('inbox-risk-later', 2, 400, 3, 2, 'confirmed'),
  ('inbox-risk-shop', 1, 100, -1, -2, 'confirmed'),
  ('inbox-risk-third', 1, 100, 0, -1, 'confirmed')
) AS batch(id, seq, qty, confirmed, required, status) ON seed.id = batch.id;

INSERT INTO shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, note, created_by, fulfillment)
SELECT 'inbox-risk-shipment', now(), now(), id || ':1', 600, day - 3, 'manual', '合成发货凭据',
  '0199f0a0-0000-7000-8000-000000000002',
  '{"kind":"verified","unit":"件","evidence":"合成发货凭据","reviewReason":null}'
FROM risk_inbox_fixture WHERE seq = 2;

INSERT INTO receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, note, created_by, fulfillment)
SELECT 'inbox-risk-receipt', now(), now(), id || ':1', 600, day - 2, 'packaging', 'workbench', '合成收货凭据',
  '0199f0a0-0000-7000-8000-000000000002', '{"kind":"received","disposition":"normal","unit":"件","evidence":"合成收货凭据","reviewReason":null}'
FROM risk_inbox_fixture WHERE seq = 2;

INSERT INTO import_batches (id, created_at, updated_at, file_id, template, status, source_key,
  file_meta, stats, decisions, created_by, committed_by, committed_at)
VALUES ('inbox-risk-import', now(), now(), 'inbox-risk-file', 'po-master-v1', 'committed', 'inbox-risk-sheet',
  '{"sheets":[{"name":"达肤妍项目进度表","hidden":false},{"name":"合成采购明细","hidden":false},{"name":"合成第三品牌项目进度表","hidden":false}],"coreXmlModifiedAt":null,"bytes":0,"pendingLinks":0}',
  '{"rows":4,"byAction":{},"byIssue":{},"pendingAliases":0,"pendingCodes":0,"pendingLinks":0}',
  '{"issueDecisions":{},"rowSkips":[],"conflictResolutions":[]}',
  '0199f0a0-0000-7000-8000-000000000001', '0199f0a0-0000-7000-8000-000000000001', now());

INSERT INTO procurement_observations (import_batch_id, sheet_name, row_no, finished_line_ids, material_line_id, reasons, fact)
VALUES ('inbox-risk-import', '达肤妍项目进度表', 2, ARRAY['inbox-risk-shop'], NULL, ARRAY[]::text[], '{}'),
  ('inbox-risk-import', '合成采购明细', 3, ARRAY['inbox-risk-split'], 'inbox-risk-no-batch', ARRAY[]::text[],
   '{"source":{"sheetName":"合成采购明细","rowNo":3},"status":"active","oa":{"raw":null,"refs":[],"source":null},
     "productCodes":{"raw":null,"source":null},"componentCodeRaw":null,"componentNameRaw":"合成采购子件",
     "poRaw":"SYN-RISK-NO-BATCH","supplierRaw":null,"buyerRaw":null,"quantityRaw":"100","quantity":100,"unitRaw":"件"}'),
  ('inbox-risk-import', '合成第三品牌项目进度表', 4, ARRAY['inbox-risk-third'], NULL, ARRAY[]::text[], '{}'),
  ('inbox-risk-import', '合成采购明细', 5, ARRAY['inbox-risk-third'], 'inbox-risk-third-material', ARRAY[]::text[],
   '{"source":{"sheetName":"合成采购明细","rowNo":5},"status":"active","oa":{"raw":null,"refs":[],"source":null},
     "productCodes":{"raw":null,"source":null},"componentCodeRaw":null,"componentNameRaw":"合成第三品牌包材",
     "poRaw":"SYN-RISK-THIRD-MAT","supplierRaw":null,"buyerRaw":null,"quantityRaw":"100","quantity":100,"unitRaw":"件"}');

INSERT INTO procurement_finished_lines (material_line_id, finished_line_id)
VALUES ('inbox-risk-no-batch', 'inbox-risk-split'), ('inbox-risk-third-material', 'inbox-risk-third');

COMMIT;
