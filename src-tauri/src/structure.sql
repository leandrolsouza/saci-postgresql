SELECT jsonb_build_object(
  'database', current_database(), 'schema', n.nspname, 'name', c.relname,
  'comment', coalesce(obj_description(c.oid, 'pg_class'), ''),
  'columns', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'name', a.attname, 'number', a.attnum, 'type', format_type(a.atttypid,a.atttypmod),
      'required', a.attnotnull, 'default', coalesce(pg_get_expr(d.adbin,d.adrelid),''),
      'generated', a.attidentity <> '' OR coalesce(to_jsonb(a)->>'attgenerated','') <> '',
      'comment', coalesce(col_description(c.oid,a.attnum),'')
    ) ORDER BY a.attnum)
    FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d
      ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  ), '[]'),
  'constraints', coalesce((
    SELECT jsonb_agg(jsonb_build_object('name', k.conname, 'kind', k.contype,
      'definition', pg_get_constraintdef(k.oid), 'locked', NOT k.conislocal OR k.conparentid<>0
    ) ORDER BY k.conname)
    FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype IN ('p','f','u','c','x')
  ), '[]'),
  'indexes', coalesce((
    SELECT jsonb_agg(jsonb_build_object('name', i.relname, 'definition', pg_get_indexdef(i.oid),
      'locked', EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conindid=i.oid AND contype IN ('p','u','x'))
        OR EXISTS (SELECT FROM pg_catalog.pg_inherits WHERE inhrelid=i.oid)
    ) ORDER BY i.relname)
    FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid WHERE x.indrelid=c.oid
  ), '[]'),
  'triggers', coalesce((
    SELECT jsonb_agg(jsonb_build_object('name', g.tgname, 'definition', pg_get_triggerdef(g.oid),
      'mode', g.tgenabled, 'locked', coalesce(to_jsonb(g)->>'tgparentid','0') <> '0'
    ) ORDER BY g.tgname)
    FROM pg_catalog.pg_trigger g WHERE g.tgrelid=c.oid AND NOT g.tgisinternal
  ), '[]')
)
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE c.oid=$1 AND c.relkind IN ('r','p') AND c.relpersistence <> 't'
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND has_schema_privilege(n.oid,'USAGE')
