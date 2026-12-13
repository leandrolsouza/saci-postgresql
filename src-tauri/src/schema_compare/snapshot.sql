-- The transaction search path makes local references portable between schemas.
WITH objects AS (
 SELECT c.*, EXISTS (
   SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass
   AND d.objid=c.oid AND d.deptype='e'
 ) OR c.relispartition OR c.relkind IN ('p','m','f')
   OR c.relname IN (SELECT relname FROM pg_class WHERE relnamespace='pg_catalog'::regnamespace)
   OR c.relpersistence <> 'p' OR c.relrowsecurity OR c.reloptions IS NOT NULL
   OR EXISTS (SELECT FROM pg_inherits WHERE inhrelid=c.oid OR inhparent=c.oid)
   AS manual
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m','f','S')
), cols AS (
 SELECT c.relname, c.manual, a.*, format_type(a.atttypid,a.atttypmod) AS typ,
   CASE WHEN a.attidentity<>'' THEN
     'GENERATED ' || CASE WHEN a.attidentity='a' THEN 'ALWAYS' ELSE 'BY DEFAULT' END || ' AS IDENTITY'
   ELSE pg_get_expr(ad.adbin,ad.adrelid) END AS expr,
   ad.oid AS adid, a.attcollation<>t.typcollation AS collated,
   t.typnamespace <> 'pg_catalog'::regnamespace AS custom
 FROM objects c JOIN pg_attribute a ON a.attrelid=c.oid
 JOIN pg_type t ON t.oid=a.atttypid
 LEFT JOIN pg_attrdef ad ON ad.adrelid=c.oid AND ad.adnum=a.attnum
 WHERE c.relkind IN ('r','p','f') AND a.attnum>0 AND NOT a.attisdropped
)
SELECT 'table' AS kind, '' AS parent, relname::text AS name, '' AS def,
 NULL::text AS expr, false AS required, manual, ARRAY[]::text[] AS refs, 0 AS pos, NULL::text AS primary_key
FROM objects WHERE relkind IN ('r','p','f')
UNION ALL
SELECT 'column',relname,attname,typ,expr,attnotnull,
 manual OR collated OR custom OR COALESCE(to_jsonb(cols)->>'attgenerated','')<>'',
 ARRAY(SELECT s.relname::text FROM pg_depend d JOIN objects s ON s.oid=d.refobjid
   WHERE d.classid='pg_attrdef'::regclass AND d.objid=adid AND d.refclassid='pg_class'::regclass AND s.relkind='S'),
 attnum, (SELECT k.conname::text FROM pg_constraint k
          WHERE k.conrelid=attrelid AND k.contype='p' AND attnum=ANY(k.conkey))
 FROM cols
UNION ALL
SELECT CASE k.contype WHEN 'f' THEN 'foreignKey' WHEN 'p' THEN 'primaryKey'
 WHEN 'u' THEN 'unique' ELSE 'check' END,c.relname,k.conname,pg_get_constraintdef(k.oid),
 NULL,false,c.manual OR k.contype NOT IN ('f','p','u','c'),
 ARRAY(SELECT r.relname::text FROM objects r WHERE r.oid=k.confrelid),0,NULL
FROM objects c JOIN pg_constraint k ON k.conrelid=c.oid WHERE k.contype<>'n'
UNION ALL
SELECT 'index',c.relname,i.relname,
 substr(pg_get_indexdef(i.oid),1+length(format('CREATE %sINDEX %I ON %I.%I ',
 CASE WHEN x.indisunique THEN 'UNIQUE ' ELSE '' END,i.relname,$1,c.relname))),
 NULL,x.indisunique,
 c.manual OR NOT x.indisvalid,ARRAY[]::text[],0,NULL
FROM objects c JOIN pg_index x ON x.indrelid=c.oid JOIN pg_class i ON i.oid=x.indexrelid
WHERE NOT EXISTS (SELECT FROM pg_constraint k WHERE k.conindid=i.oid AND k.contype IN ('p','u','x'))
UNION ALL
SELECT 'view','',c.relname,pg_get_viewdef(c.oid,false),NULL,false,c.manual,
 ARRAY(SELECT DISTINCT r.relname::text FROM pg_rewrite w JOIN pg_depend d
   ON d.classid='pg_rewrite'::regclass AND d.objid=w.oid AND d.refclassid='pg_class'::regclass
   JOIN objects r ON r.oid=d.refobjid WHERE w.ev_class=c.oid AND r.oid<>c.oid ORDER BY 1),0,NULL
FROM objects c WHERE c.relkind IN ('v','m')
UNION ALL
SELECT 'sequence','',c.relname,
 format('AS %s INCREMENT BY %s MINVALUE %s MAXVALUE %s START WITH %s CACHE %s %s',
 s.seqtypid::regtype,s.seqincrement,s.seqmin,s.seqmax,s.seqstart,s.seqcache,
 CASE WHEN s.seqcycle THEN 'CYCLE' ELSE 'NO CYCLE' END),
 NULL,false,c.manual,ARRAY[]::text[],0,NULL
FROM objects c JOIN pg_sequence s ON s.seqrelid=c.oid
WHERE NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass
 AND d.objid=c.oid AND d.deptype='i')
UNION ALL
SELECT 'ownership',t.relname,s.relname,quote_ident(a.attname),NULL,false,
 t.manual OR s.manual,ARRAY[s.relname::text],0,NULL
FROM objects s JOIN pg_depend d ON d.classid='pg_class'::regclass AND d.objid=s.oid
 AND d.refclassid='pg_class'::regclass AND d.deptype='a'
JOIN objects t ON t.oid=d.refobjid
JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=d.refobjsubid
WHERE s.relkind='S'
ORDER BY 2,9,3
