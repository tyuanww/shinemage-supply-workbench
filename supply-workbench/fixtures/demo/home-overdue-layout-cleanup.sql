BEGIN;

DELETE FROM delivery_batches WHERE order_line_id LIKE 'home-overdue-layout:%';
DELETE FROM order_lines WHERE id LIKE 'home-overdue-layout:%';
DELETE FROM purchase_orders WHERE id LIKE 'home-overdue-layout:%';

COMMIT;
