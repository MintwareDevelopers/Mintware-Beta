-- T55 owner verification. Metadata only: no application rows, credentials, or DDL.
-- Run with your existing authenticated psql session: \i scripts/agentic/verify-hosted-issuer.sql
-- Every row must report ok=true. ROLLBACK closes the read-only transaction.
BEGIN TRANSACTION READ ONLY;
WITH expected(name) AS (VALUES
  ('agentic_asset_versions'),
  ('agentic_asset_reviewers'),
  ('agentic_tasks'),
  ('agentic_task_plans'),
  ('agentic_task_approvals'),
  ('agentic_task_attempts'),
  ('agentic_task_events'),
  ('agentic_fact_decisions'),
  ('agentic_monitor_operators'),
  ('agentic_monitor_runs'),
  ('agentic_monitor_findings'),
  ('agentic_monitor_events'),
  ('agentic_ops_events'),
  ('agentic_issuer_flows'),
  ('agentic_issuer_documents')
), checked AS (
 SELECT e.name, c.oid, c.relrowsecurity,
   NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0) AS no_public,
   NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) r
     CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
     WHERE has_table_privilege(r,c.oid,p)) AS private
 FROM expected e LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||e.name)
)
SELECT 'table' AS kind,name,coalesce(oid IS NOT NULL AND relrowsecurity AND no_public AND private,false) AS ok FROM checked ORDER BY name;
WITH expected(name,service_execute) AS (VALUES
  ('agentic_asset_access(text,uuid,text,integer,text,jsonb)',true),
  ('agentic_dossier_complete(uuid,uuid,text,jsonb,jsonb)',true),
  ('agentic_dossier_result_valid(jsonb)',false),
  ('agentic_fact_access(text,uuid,text,integer,text,jsonb,jsonb)',true),
  ('agentic_fact_access_unserialized(text,uuid,text,integer,text,jsonb,jsonb)',false),
  ('agentic_fact_append_only()',false),
  ('agentic_issuer_access(text,uuid,text,text[],boolean,text,jsonb)',true),
  ('agentic_monitor_access(uuid,text,uuid,text)',true),
  ('agentic_monitor_rows(uuid)',false),
  ('agentic_monitor_worker(uuid,bigint,jsonb)',true),
  ('agentic_ops_append(jsonb,text)',true),
  ('agentic_ops_entries(integer,timestamptz)',true),
  ('agentic_ops_immutable()',false),
  ('agentic_ops_lock(text,uuid,boolean)',true),
  ('agentic_task_event(uuid,uuid,text)',false),
  ('agentic_task_member(uuid,text)',false),
  ('agentic_task_snapshot(uuid,uuid)',false),
  ('agentic_task_user(uuid,uuid,text,jsonb)',true),
  ('agentic_task_worker(uuid,uuid,jsonb)',true)
), checked AS (
 SELECT e.name, e.service_execute, p.oid,
   NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) AS no_public,
   NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
     AND has_function_privilege('service_role',p.oid,'EXECUTE')=e.service_execute AS grants
 FROM expected e LEFT JOIN pg_proc p ON p.oid=to_regprocedure('public.'||e.name)
)
SELECT 'function' AS kind,name,coalesce(oid IS NOT NULL AND no_public AND grants,false) AS ok FROM checked ORDER BY name;
ROLLBACK;
