\set ON_ERROR_STOP on
-- Run in a fresh disposable DB after all migrations.
\ir live_timetable_public_view_management_setup.sql

begin;
set local statement_timeout = '15s';

update public.live_timetables set is_published = true, public_view_enabled = true
where id = '78200000-0000-4000-8000-000000000020';

insert into public.live_timetable_stages (
  id, workspace_id, live_timetable_id, source_event_day_id, event_day_position,
  source_stage_id, name, position, planned_start_time, sections, projection_version, progress_status
) values (
  '78200000-0000-4000-8000-000000000031', '78200000-0000-4000-8000-000000000010',
  '78200000-0000-4000-8000-000000000020', 'day-a', 0, 'stage-b', 'Stage B', 1, '10:00', '[]', 1, 'empty'
);

create function pg_temp.require_pilot(value boolean, description text) returns void
language plpgsql as $$
begin
  if value is not true then raise exception '%', description; end if;
end;
$$;

do $acl$
declare
  role_name name;
  endpoint regprocedure;
begin
  foreach endpoint in array array[
    'public.manage_live_push_pilot(text,uuid,text,integer,integer,text,text,text,text)'::regprocedure,
    'public.claim_live_push_pilot_test(uuid,text,integer,integer,uuid,uuid,uuid)'::regprocedure,
    'public.finish_live_push_pilot_test(uuid,uuid,integer,text,timestamptz)'::regprocedure
  ] loop
    foreach role_name in array array['anon', 'authenticated']::name[] loop
      perform pg_temp.require_pilot(not has_function_privilege(role_name, endpoint, 'EXECUTE')
        and not has_schema_privilege(role_name, 'live_push_private', 'USAGE'), 'browser access to pilot state');
    end loop;
    perform pg_temp.require_pilot(has_function_privilege('service_role', endpoint, 'EXECUTE')
      and not has_table_privilege('service_role', 'live_push_private.devices', 'SELECT'), 'service access contract');
  end loop;
end;
$acl$;

set local role service_role;
do $register$
declare
  id uuid := '78200000-0000-4000-8000-000000000021';
  endpoint text := 'https://fcm.googleapis.com/fcm/send/synthetic';
  registration jsonb;
begin
  registration := public.manage_live_push_pilot('register', id, '1', 0, 0, repeat('a',64), endpoint, 'key', 'auth');
  perform pg_temp.require_pilot(registration->>'registered' = 'true', 'register Stage A through service role');
  perform pg_temp.require_pilot(public.manage_live_push_pilot(
    'register', id, '1', 0, 1, repeat('a',64), endpoint, 'key', 'auth')->>'deviceId' = registration->>'deviceId',
    'Stage B shares the device');
  perform pg_temp.require_pilot(public.manage_live_push_pilot(
    'register', id, '1', 0, 1, repeat('b',64), endpoint, 'key', 'auth')->>'code' = 'subscription_unavailable',
    'a different management token cannot claim the endpoint');
  perform pg_temp.require_pilot(public.manage_live_push_pilot(
    'register', id, '2', 0, 1, repeat('a',64), endpoint, 'key', 'auth')->>'code' = 'target_changed',
    'a different projection cannot register this Stage');
  perform public.manage_live_push_pilot('unregister', id, '1', 0, 0, repeat('a',64), null, null, null);
  perform pg_temp.require_pilot(public.manage_live_push_pilot(
    'status', id, '1', 0, 1, repeat('a',64), endpoint, null, null)->>'subscriptionCurrent' = 'true',
    'Stage A removal preserves Stage B and the device');
end;
$register$;
reset role;

do $delivery$
<<claim_delivery>>
declare
  id uuid := '78200000-0000-4000-8000-000000000021';
  owner_id uuid := '78200000-0000-4000-8000-000000000001';
  device_id uuid := (select device.id from live_push_private.devices as device);
  notification_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  original_expiry timestamptz;
  claim jsonb;
begin
  perform pg_temp.require_pilot(public.claim_live_push_pilot_test(
    id, '1', 0, 0, device_id, notification_id, owner_id)->>'status' = 'no_candidate', 'removed Stage has no candidate');
  perform pg_temp.require_pilot(public.claim_live_push_pilot_test(
    id, '1', 0, 1, device_id, notification_id, gen_random_uuid())->>'status' = 'no_candidate', 'only Owner may send');
  claim := public.claim_live_push_pilot_test(id, '1', 0, 1, device_id, notification_id, owner_id);
  perform pg_temp.require_pilot(claim->>'attempt' = '1', 'consume first attempt before send');
  original_expiry := (claim->>'expiresAt')::timestamptz;
  perform pg_temp.require_pilot(public.claim_live_push_pilot_test(
    id, '1', 0, 1, device_id, notification_id, owner_id)->>'status' = 'waiting', 'duplicate worker observes active lease');

  update live_push_private.test_deliveries as d set next_attempt_at = clock_timestamp() - interval '1 second'
  where d.notification_id = claim_delivery.notification_id;
  claim := public.claim_live_push_pilot_test(id, '1', 0, 1, device_id, notification_id, owner_id);
  perform pg_temp.require_pilot(claim->>'attempt' = '2' and (claim->>'expiresAt')::timestamptz = original_expiry,
    'recover a stopped worker using a new attempt with unchanged deadline');
  perform pg_temp.require_pilot(public.finish_live_push_pilot_test(device_id, notification_id, 1, 'invalidated', null)
    = 'superseded', 'late result cannot invalidate the current lease');
  update live_push_private.test_deliveries as d set next_attempt_at = clock_timestamp() - interval '1 second'
  where d.notification_id = claim_delivery.notification_id;
  perform pg_temp.require_pilot(public.claim_live_push_pilot_test(
    id, '1', 0, 1, device_id, notification_id, owner_id)->>'attempt' = '3', 'consume third attempt');
  perform pg_temp.require_pilot(public.claim_live_push_pilot_test(
    id, '1', 0, 1, device_id, notification_id, owner_id)->>'status' = 'exhausted', 'no fourth attempt');
  perform pg_temp.require_pilot(public.finish_live_push_pilot_test(device_id, notification_id, 3, 'retry', null)
    = 'stopped', 'stop at attempt limit');

  claim := public.claim_live_push_pilot_test(id, '1', 0, 1, device_id, other_id, owner_id);
  perform pg_temp.require_pilot(claim->>'status' = 'claimed', 'a distinct notification can be sent');
  perform pg_temp.require_pilot(public.finish_live_push_pilot_test(
    device_id, other_id, 1, 'retry', (claim->>'expiresAt')::timestamptz) = 'stopped',
    'Retry-After cannot extend deadline');
  update public.live_timetables set public_view_enabled = false, management_revision = management_revision + 1
  where public_id = claim_delivery.id;
  perform public.manage_live_push_pilot('unregister', id, '1', 0, 1, repeat('a',64), null, null, null);
  perform pg_temp.require_pilot(not exists (select from live_push_private.registrations)
    and exists (select from live_push_private.devices), 'removal while closed retains the device only');
end;
$delivery$;

rollback;
\echo 'Live Web Push pilot checks passed.'
