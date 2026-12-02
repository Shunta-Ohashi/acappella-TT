\set ON_ERROR_STOP on
\if :{?test_db_url}
\else
  \echo 'Pass -v test_db_url=<disposable same-server PostgreSQL connection string>.'
  \quit 2
\endif
-- Run after the synthetic #16 fixture and the #17 migration in the same
-- disposable database. The competing connection must use that database only.
set statement_timeout = '20s';
\set live_id 78200000-0000-4000-8000-000000000020
\set public_id 78200000-0000-4000-8000-000000000021
\set owner_id 78200000-0000-4000-8000-000000000001
select set_config('test.public_view_live', :'live_id', false);
select set_config('test.public_view_id', :'public_id', false);

create function pg_temp.public_view_preserved_data()
returns jsonb language sql as $$
  select jsonb_build_object(
    'cloud', (select to_jsonb(e) from public.cloud_events e where event_id = 'public-view-fixture'),
    'workspace', (select to_jsonb(w) from public.workspaces w
      where id = '78200000-0000-4000-8000-000000000010'),
    'stage', (select to_jsonb(s) - 'updated_at' from public.live_timetable_stages s
      where live_timetable_id = current_setting('test.public_view_live')::uuid),
    'entry', (select to_jsonb(e) from public.live_timetable_entries e
      where live_timetable_id = current_setting('test.public_view_live')::uuid),
    'assignment', (select to_jsonb(o) from public.live_timetable_stage_operators o
      where live_timetable_id = current_setting('test.public_view_live')::uuid)
  )
$$;
create temp table public_view_baseline as select pg_temp.public_view_preserved_data() as value;

do $acl$
declare
  endpoint regprocedure;
  role_name text;
begin
  foreach endpoint in array array[
    'public.load_live_timetable_authorized_with_public_view(uuid)'::regprocedure,
    'public.set_live_timetable_public_view(uuid,text,boolean)'::regprocedure
  ] loop
    if not has_function_privilege('authenticated', endpoint, 'EXECUTE')
      or has_function_privilege('anon', endpoint, 'EXECUTE')
      or has_function_privilege('service_role', endpoint, 'EXECUTE') then
      raise exception 'Incorrect public-view endpoint grants';
    end if;
  end loop;
  foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(role_name,
      'public.update_live_timetable_visibility(uuid,text,boolean,boolean)', 'EXECUTE') then
      raise exception 'Visibility helper is executable by %', role_name;
    end if;
  end loop;
  if exists (select 1 from (values ('live_timetables'), ('live_timetable_stages'),
      ('live_timetable_entries'), ('live_timetable_stage_operators')) tables(name)
    where has_table_privilege('anon', 'public.' || name, 'SELECT,INSERT,UPDATE,DELETE')
      or has_any_column_privilege('anon', 'public.' || name, 'SELECT,INSERT,UPDATE')) then
    raise exception 'Anonymous table access has widened';
  end if;
end;
$acl$;
set role anon;
do $anonymous_denied$
begin
  begin
    perform public.set_live_timetable_public_view(current_setting('test.public_view_live')::uuid,
      '9007199254740993', true);
    raise exception 'Anonymous public mutation was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.load_live_timetable_authorized_with_public_view(
      current_setting('test.public_view_live')::uuid);
    raise exception 'Anonymous management read was accepted';
  exception when insufficient_privilege then null;
  end;
end;
$anonymous_denied$;
reset role;
set role authenticated;
do $non_owners$
declare
  actor text;
  target uuid := current_setting('test.public_view_live')::uuid;
begin
  foreach actor in array array[
    '78200000-0000-4000-8000-000000000002', '78200000-0000-4000-8000-000000000003',
    '78200000-0000-4000-8000-000000000004', ''
  ] loop
    perform set_config('request.jwt.claim.sub', actor, false);
    begin
      perform public.set_live_timetable_public_view(target, '9007199254740993', true);
      raise exception 'Non-owner public mutation was accepted for %', actor;
    exception when insufficient_privilege then null;
    end;
    if right(actor, 1) in ('2', '3') then
      if (public.load_live_timetable_authorized_with_public_view(target) -> 'publicViewEnabled')
        is distinct from 'null'::jsonb then raise exception 'Non-owner saw the opt-in'; end if;
    else
      begin
        perform public.load_live_timetable_authorized_with_public_view(target);
        raise exception 'Out-of-scope management read was accepted';
      exception when insufficient_privilege then null;
      end;
    end if;
  end loop;
end;
$non_owners$;
set request.jwt.claim.sub = :'owner_id';
do $enable_progress$
declare
  target uuid := current_setting('test.public_view_live')::uuid;
  before_read jsonb := public.load_live_timetable_authorized_with_public_view(target);
  old_mutation jsonb;
begin
  if before_read -> 'publicViewEnabled' is distinct from 'false'::jsonb
    or before_read #>> '{timetable,live,managementRevision}' is distinct from '9007199254740993' then
    raise exception 'The #16 row failed to upgrade';
  end if;
  begin
    perform public.set_live_timetable_public_view(target, '9007199254740993', true);
    raise exception 'Invalid public start with disabled Live progress';
  exception when object_not_in_prerequisite_state then null;
  end;
  old_mutation := public.set_live_timetable_publication(target, '9007199254740993', true);
  if old_mutation is distinct from jsonb_build_object('status', 'ok', 'liveId', target,
      'projectionVersion', '1', 'managementRevision', '9007199254740994', 'isPublished', true) then
    raise exception 'Legacy publication RPC response changed';
  end if;
  perform set_config('test.public_view_legacy_mutation', old_mutation::text, false);
end;
$enable_progress$;
reset role;
set role anon;
select public.load_live_timetable_public(:'public_id') is null as progress_only_denied \gset
\if :progress_only_denied
\else
  \quit 3
\endif
reset role;
set role authenticated;
do $start_public$
declare
  target uuid := current_setting('test.public_view_live')::uuid;
  changed jsonb;
  owner_read jsonb;
begin
  changed := public.set_live_timetable_public_view(target, '9007199254740994', true);
  owner_read := public.load_live_timetable_authorized_with_public_view(target);
  if changed ->> 'managementRevision' is distinct from '9007199254740995'
    or changed -> 'publicViewEnabled' is distinct from 'true'::jsonb
    or owner_read -> 'publicViewEnabled' is distinct from 'true'::jsonb
    or owner_read -> 'timetable' is distinct from public.load_live_timetable_authorized(target)
    or jsonb_typeof(owner_read #> '{timetable,live,managementRevision}') <> 'string' then
    raise exception 'Owner read/mutation contracts differ';
  end if;
  if public.set_live_timetable_public_view(target, '9007199254740995', true)
      is distinct from changed
    or public.load_live_timetable_authorized_with_public_view(target) is distinct from owner_read then
    raise exception 'Same-state request changed state, revision, or metadata';
  end if;
  begin
    perform public.set_live_timetable_public_view(target, '9007199254740994', false);
    raise exception 'Stale revision was accepted';
  exception when serialization_failure then null;
  end;
  if public.load_live_timetable_authorized_with_public_view(target) is distinct from owner_read then
    raise exception 'Rejected revision changed state';
  end if;
  perform set_config('test.public_view_legacy_read', (owner_read -> 'timetable')::text, false);
end;
$start_public$;
reset role;
set role anon;
do $public_dto$
declare
  id uuid := current_setting('test.public_view_id')::uuid;
  payload jsonb := public.load_live_timetable_public(id);
begin
  if payload #>> '{live,publicId}' is distinct from id::text
    or payload #>> '{stages,0,sections,0,name}' is distinct from 'Synthetic Section'
    or payload #>> '{stages,0,entries,0,status}' is distinct from 'completed'
    or payload::text ~ '"(liveId|workspaceId|sourceStageId|operatorUserId|startedBy)"' then
    raise exception 'Unexpected anon DTO';
  end if;
  perform set_config('test.public_view_public_dto', payload::text, false);
end;
$public_dto$;
reset role;
set role authenticated;
do $stop$
begin
  if public.set_live_timetable_public_view(current_setting('test.public_view_live')::uuid,
    '9007199254740995', false) -> 'isPublished' is distinct from 'true'::jsonb then
    raise exception 'Public stop changed Live progress';
  end if;
end;
$stop$;
reset role;
set role anon;
select public.load_live_timetable_public(:'public_id') is null as explicit_stop_denied \gset
\if :explicit_stop_denied
\else
  \quit 3
\endif
reset role;
set role authenticated;
select public.set_live_timetable_public_view(:'live_id', '9007199254740996', true);
do $progress_off$
declare
  target uuid := current_setting('test.public_view_live')::uuid;
  id uuid := current_setting('test.public_view_id')::uuid;
begin
  if public.load_live_timetable_public(id) #>> '{live,publicId}' is distinct from id::text then
    raise exception 'Republish changed the public ID';
  end if;
  perform public.set_live_timetable_publication(target, '9007199254740997', false);
end;
$progress_off$;
reset role;
do $persisted_off$
begin
  if not exists(select 1 from public.live_timetables where id = current_setting('test.public_view_live')::uuid
    and not is_published and not public_view_enabled and management_revision = 9007199254740998) then
    raise exception 'Progress off did not atomically clear both flags';
  end if;
end;
$persisted_off$;
set role authenticated;
select public.set_live_timetable_publication(:'live_id', '9007199254740998', true);
reset role;
set role anon;
select public.load_live_timetable_public(:'public_id') is null as progress_restart_denied \gset
\if :progress_restart_denied
\else
  \quit 3
\endif
reset role;
\echo PASS roles, bigint CAS, legacy response, anonymous lifecycle and stable public ID

create extension if not exists dblink with schema extensions;
select extensions.dblink_connect('public_view_competitor', :'test_db_url');
select extensions.dblink_exec('public_view_competitor', $remote$
  set application_name = 'acappella-public-view-competitor';
  set statement_timeout = '12s';
  set role authenticated;
  set request.jwt.claim.sub = '78200000-0000-4000-8000-000000000001';
$remote$);
create function pg_temp.await_public_view_lock(remote_sql text)
returns void language plpgsql as $$
begin
  if extensions.dblink_send_query('public_view_competitor', remote_sql) <> 1 then
    raise exception 'Failed to send concurrent mutation';
  end if;
  for attempt in 1..150 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity
      where application_name = 'acappella-public-view-competitor' and wait_event_type = 'Lock') then
      return;
    end if;
    perform pg_sleep(0.02);
  end loop;
  raise exception 'Concurrent mutation did not wait for the management lock';
end;
$$;

begin;
set local role authenticated;
select public.set_live_timetable_public_view(:'live_id', '9007199254740999', true);
reset role;
select pg_temp.await_public_view_lock($remote$
  do $race$ begin
    perform public.set_live_timetable_publication('78200000-0000-4000-8000-000000000020',
      '9007199254740999', false);
    raise exception 'Both public start and progress off succeeded with the same revision';
  exception when serialization_failure then null;
  end; $race$;
$remote$);
commit;
select status from extensions.dblink_get_result('public_view_competitor') as result(status text);
select count(*) from extensions.dblink_get_result('public_view_competitor') as result(status text);

begin;
set local role authenticated;
select public.set_live_timetable_public_view(:'live_id', '9007199254741000', false);
reset role;
select pg_temp.await_public_view_lock($remote$
  do $race$ begin
    perform public.set_live_timetable_stage_operator('78200000-0000-4000-8000-000000000020',
      'stage-a', '78200000-0000-4000-8000-000000000030', '78200000-0000-4000-8000-000000000002',
      false, '9007199254741000', '1');
    raise exception 'Both public stop and stage assignment succeeded with the same revision';
  exception when serialization_failure then null;
  end; $race$;
$remote$);
commit;
select status from extensions.dblink_get_result('public_view_competitor') as result(status text);
select count(*) from extensions.dblink_get_result('public_view_competitor') as result(status text);
select extensions.dblink_disconnect('public_view_competitor');

do $preservation$
begin
  if pg_temp.public_view_preserved_data() is distinct from
    (select value from pg_temp.public_view_baseline) then
    raise exception 'Cloud state, stage revision, entry record or assignment changed';
  end if;
  if not exists(select 1 from public.live_timetables where id = current_setting('test.public_view_live')::uuid
    and is_published and not public_view_enabled and management_revision = 9007199254741001) then
    raise exception 'Final visibility state differs from the winning mutations';
  end if;
end;
$preservation$;
\echo PASS observed both lock waits, rejected both competing stale requests and preserved records
select 'LEGACY_READ:' || current_setting('test.public_view_legacy_read');
select 'LEGACY_MUTATION:' || current_setting('test.public_view_legacy_mutation');
select 'PUBLIC_DTO:' || current_setting('test.public_view_public_dto');
