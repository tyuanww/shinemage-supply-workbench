-- Apply after fixtures/demo/frontend-closeout.sql in the management preview database.
BEGIN;

INSERT INTO shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, note, created_by, fulfillment)
VALUES ('kit-preview-shipment', now(), now(), 'ui-demo-batch-chase', 600, (now() AT TIME ZONE 'Asia/Shanghai')::date - 3,
  'manual', '合成发货凭据', '0199f0a0-0000-7000-8000-000000000001',
  '{"kind":"verified","unit":"件","evidence":"合成发货凭据","reviewReason":null}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, note, created_by, fulfillment)
VALUES ('kit-preview-receipt', now(), now(), 'ui-demo-batch-chase', 250, (now() AT TIME ZONE 'Asia/Shanghai')::date - 2,
  'finished', 'workbench', '合成实收凭据', '0199f0a0-0000-7000-8000-000000000001',
  '{"kind":"received","disposition":"normal","unit":"件","evidence":"合成实收凭据","reviewReason":null}')
ON CONFLICT (id) DO NOTHING;

UPDATE delivery_batches SET status = 'partially_received', status_changed_at = created_at - interval '2 days'
WHERE id = 'ui-demo-batch-chase';
UPDATE order_lines SET stage = 'partially_received', stage_changed_at = created_at - interval '2 days'
WHERE id = 'ui-demo-line-chase';

COMMIT;
