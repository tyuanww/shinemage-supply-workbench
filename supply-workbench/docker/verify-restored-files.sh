#!/bin/bash
set -euo pipefail
umask 077

: "${PGDATABASE:?Set PGDATABASE to the restored database}"
: "${UPLOADS_DIR:?Set UPLOADS_DIR to the restored uploads directory}"
uploads_dir=$(cd -- "$UPLOADS_DIR" && pwd -P)
references=$(mktemp)
trap 'unlink "$references"' EXIT

psql -XqAt --no-password --set=ON_ERROR_STOP=1 --field-separator=$'\t' > "$references" <<'SQL'
BEGIN READ ONLY;
WITH file_refs (source, store, file_id, expected_size) AS (
  SELECT 'stored_file', 'uploads', sha256, size FROM stored_files
  UNION ALL SELECT 'import_batch', 'uploads', file_id, NULL FROM import_batches
  UNION ALL SELECT 'procurement_source', 'uploads', file_id, NULL FROM procurement_import_files
  UNION ALL SELECT 'delivery_note', 'uploads', file_id, NULL FROM delivery_notes WHERE file_id IS NOT NULL
  UNION ALL SELECT 'product_image', 'image', file_id, NULL FROM product_images
  UNION ALL SELECT 'product_workbook_original', 'uploads', file_hash, NULL FROM product_workbook_imports
    WHERE session #>> '{preview,originalAvailable}' = 'true'
  UNION ALL SELECT 'development_workbook_original', 'uploads', progress #>> '{source,fileId}', NULL
    FROM product_development_projects WHERE progress #> '{source,fileId}' IS NOT NULL
  UNION ALL
    SELECT 'product_version_image', 'image', image ->> 'fileId', NULL
    FROM product_archive_versions, jsonb_array_elements(snapshot -> 'images') AS image
  UNION ALL
    SELECT 'product_workbook_image', 'preview', image ->> 'sha256', NULL
    FROM product_workbook_imports,
      jsonb_array_elements(session #> '{workbook,products}') AS product_row,
      jsonb_array_elements(product_row -> 'images') AS image
  UNION ALL
    SELECT 'weekly_report_export', 'uploads', entry ->> 'fileId', NULL
    FROM weekly_reports, jsonb_array_elements(exports) AS entry
    WHERE entry ->> 'format' IS DISTINCT FROM 'feishu' OR entry ->> 'fileId' IS NOT NULL
), normalized AS (
  SELECT source, store, CASE WHEN file_id ~ '^[a-f0-9]{64}$' THEN file_id ELSE '-' END AS digest, expected_size
  FROM file_refs
)
SELECT store, digest, coalesce(min(expected_size)::text, '-'), coalesce(max(expected_size)::text, '-'),
  count(*), string_agg(DISTINCT source, ',' ORDER BY source)
FROM normalized
GROUP BY store, digest
ORDER BY store, digest;
ROLLBACK;
SQL

issue_for() {
  local store=$1 digest=$2 min_size=$3 max_size=$4
  if [[ ! "$digest" =~ ^[a-f0-9]{64}$ ]]; then printf 'invalid_reference'; return; fi
  local bucket=${digest:0:2}
  local directory="$uploads_dir"
  if [[ "$store" == preview || ( "$store" == image &&
    ! -e "$directory/$bucket/$digest" && ! -L "$directory/$bucket/$digest" && ! -L "$directory/$bucket" ) ]]; then
    directory="$uploads_dir/product-workbook-previews"
  fi
  local file="$directory/$bucket/$digest"
  if [[ -L "$directory" || -L "$directory/$bucket" || -L "$file" ]]; then printf 'unsafe_path'; return; fi
  if [[ ! -e "$file" ]]; then printf 'missing'; return; fi
  if [[ ! -f "$file" ]]; then printf 'unsafe_path'; return; fi
  local actual
  if ! actual=$(sha256sum < "$file"); then printf 'unreadable'; return; fi
  if [[ ${actual%% *} != "$digest" ]]; then printf 'hash_mismatch'; return; fi
  if [[ "$min_size" != - ]]; then
    if ! actual=$(wc -c < "$file"); then printf 'unreadable'; return; fi
    if [[ "$min_size" != "$max_size" ]] || (( actual != min_size )); then printf 'size_mismatch'; fi
  fi
}

checked=0
reference_count=0
failures=0
while IFS=$'\t' read -r store digest min_size max_size count sources; do
  checked=$((checked + 1))
  reference_count=$((reference_count + count))
  issue=$(issue_for "$store" "$digest" "$min_size" "$max_size")
  if [[ -n "$issue" ]]; then
    printf '%s sources=%s store=%s sha256=%s references=%s\n' "$issue" "$sources" "$store" "$digest" "$count" >&2
    failures=$((failures + 1))
  fi
done < "$references"

printf 'restore_files references=%s checks=%s failures=%s\n' "$reference_count" "$checked" "$failures"
(( failures == 0 ))
