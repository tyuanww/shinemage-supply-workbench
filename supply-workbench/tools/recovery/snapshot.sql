BEGIN READ ONLY;
\pset fieldsep '\t'
SELECT format(
  'SELECT %L, to_jsonb(record) FROM public.%I AS record ORDER BY 2',
  tablename, tablename
)
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename
\gexec
ROLLBACK;
