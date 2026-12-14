WITH target AS (
  SELECT c.*, n.nspname, n.nspacl, n.nspowner
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE c.oid = $1 AND c.relkind IN ('r','p','v','m','f')
), grants AS (
  SELECT a.grantee, a.privilege_type
  FROM target t, pg_catalog.aclexplode(coalesce(t.relacl, pg_catalog.acldefault('r', t.relowner))) a
  WHERE a.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')
  UNION ALL
  SELECT a.grantee, a.privilege_type
  FROM target t, pg_catalog.aclexplode(coalesce(t.nspacl, pg_catalog.acldefault('n', t.nspowner))) a
)
SELECT r.rolname AS name, r.rolcanlogin AS login, r.rolsuper AS superuser,
       t.relowner = r.oid AS owner, t.relrowsecurity AS rls,
       t.nspname AS schema, t.relname AS relation,
       pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CONNECT') AS connect,
       ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
             WHERE pg_catalog.has_table_privilege(r.oid,t.oid,p)
             UNION ALL
             SELECT p FROM unnest(ARRAY['USAGE','CREATE']) p
             WHERE pg_catalog.has_schema_privilege(r.oid,t.relnamespace,p)) AS effective,
       ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE']) p
             WHERE NOT pg_catalog.has_table_privilege(r.oid,t.oid,p)
               AND pg_catalog.has_any_column_privilege(r.oid,t.oid,p)) AS partial,
       ARRAY(SELECT DISTINCT parent.rolname FROM pg_catalog.pg_auth_members m
             JOIN pg_catalog.pg_roles parent ON parent.oid=m.roleid
             WHERE m.member=r.oid ORDER BY 1) AS memberships,
       ARRAY(SELECT json_build_object('privilege',g.privilege_type,'source',s.rolname)
             FROM grants g LEFT JOIN pg_catalog.pg_roles s ON s.oid=g.grantee
             WHERE CASE WHEN g.grantee=0 OR g.grantee=r.oid THEN true
                        WHEN r.rolsuper THEN false
                        ELSE pg_catalog.pg_has_role(r.oid,g.grantee,'USAGE') END
             ORDER BY g.privilege_type,s.rolname) AS grants
FROM target t CROSS JOIN pg_catalog.pg_roles r
ORDER BY r.rolname LIKE 'pg\_%', r.rolname
