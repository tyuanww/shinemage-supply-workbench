BEGIN;

CREATE TEMP TABLE home_overdue_layout ON COMMIT DROP AS
SELECT 'home-overdue-layout:' || seq AS id, seq,
  'SYN-HOME-' || lpad(seq::text, 2, '0') AS po,
  '合成逾期事项 ' || lpad(seq::text, 2, '0') ||
    ' · 测试保湿护理组合装与外包装配件交付记录' AS name,
  (now() AT TIME ZONE 'Asia/Shanghai')::date - (19 - seq) AS confirmed
FROM generate_series(1, 18) AS seq;

INSERT INTO purchase_orders (id, created_at, updated_at, po_raw, po_norm, po_format, related_po_raws, lane)
SELECT id, now(), now(), po, po, 'OTHER', ARRAY[]::text[], 'material' FROM home_overdue_layout;

INSERT INTO order_lines (id, created_at, updated_at, purchase_order_id, lane, name_raw, qty_ordered, unit,
  buyer_user_id, receiver_party_id, origin, missing_in_latest_import, latest_import_presence, stage, stage_changed_at,
  next_due_batch_id, next_due_date)
SELECT id, now(), now(), id, 'material', name, 100, '件',
  '0199f0a0-0000-7000-8000-000000000002', '0199f0a0-0000-7000-8000-000000000010', 'manual', false,
  'not_applicable', 'awaiting_shipment', now(), id || ':batch', confirmed FROM home_overdue_layout;

INSERT INTO delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id,
  date_buyer_confirmed, first_confirmed_date, status, status_changed_at, origin)
SELECT id || ':batch', now(), now(), id, 1, 100, '件', '0199f0a0-0000-7000-8000-000000000010',
  confirmed, confirmed, 'confirmed', now(), 'manual' FROM home_overdue_layout;

COMMIT;
