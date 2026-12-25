BEGIN;
UPDATE products SET sku_name = '合成修订版' WHERE id = 'recovery-product';
UPDATE product_images SET slot = 'outer' WHERE id = 'recovery-image';
COMMIT;

\pset fieldsep '\t'
SELECT version, source, snapshot->>'skuName', snapshot#>>'{images,0,slot}', snapshot#>>'{images,0,fileId}'
FROM product_archive_versions
WHERE product_id = 'recovery-product'
ORDER BY version;
