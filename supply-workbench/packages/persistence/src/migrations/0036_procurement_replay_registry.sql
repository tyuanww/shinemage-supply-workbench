INSERT INTO procurement_import_files (file_id, import_batch_id)
SELECT DISTINCT ON (file_id) file_id, id
FROM import_batches
WHERE template = 'po-master-v1'
  AND status = 'committed'
  AND committed_at IS NOT NULL
  AND rolled_back_at IS NULL
  AND NOT (file_meta ? 'procurementReplayOf')
ORDER BY file_id, committed_at, created_at, id
ON CONFLICT (file_id) DO NOTHING;
