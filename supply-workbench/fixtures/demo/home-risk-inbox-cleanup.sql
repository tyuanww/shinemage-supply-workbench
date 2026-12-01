BEGIN;

DELETE FROM procurement_observations WHERE import_batch_id = 'inbox-risk-import';
DELETE FROM procurement_finished_lines WHERE material_line_id IN ('inbox-risk-no-batch', 'inbox-risk-third-material');
DELETE FROM import_batches WHERE id = 'inbox-risk-import';
DELETE FROM receipts WHERE id = 'inbox-risk-receipt';
DELETE FROM shipments WHERE id = 'inbox-risk-shipment';
DELETE FROM delivery_batches WHERE order_line_id LIKE 'inbox-risk-%';
DELETE FROM order_lines WHERE id LIKE 'inbox-risk-%';
DELETE FROM purchase_orders WHERE id LIKE 'inbox-risk-%';

COMMIT;
