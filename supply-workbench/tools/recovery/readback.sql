BEGIN READ ONLY;
\pset fieldsep '\t'
SELECT 'migration_count', count(*) FROM schema_migrations;
SELECT 'migration_tip', max(id) FROM schema_migrations;
SELECT 'procurement', orders.po_raw, delivery.id, delivery.date_buyer_confirmed,
  receipt.id, import_row.sheet_name, import_row.row_no, replay.import_batch_id
FROM purchase_orders AS orders
JOIN order_lines AS line ON line.purchase_order_id = orders.id
JOIN delivery_batches AS delivery ON delivery.order_line_id = line.id
JOIN order_line_snapshots AS snapshot ON snapshot.id = line.current_snapshot_id
JOIN import_batches AS receipt ON receipt.id = snapshot.import_batch_id
JOIN import_rows AS import_row ON import_row.id = snapshot.import_row_id
JOIN procurement_import_files AS replay ON replay.file_id = receipt.file_id;
SELECT 'delivery_note', note.id, file.sha256
FROM delivery_notes AS note JOIN stored_files AS file ON file.sha256 = note.file_id;
ROLLBACK;
