begin;

create schema live_push_private;
revoke all on schema live_push_private from public, anon, authenticated;
grant usage on schema live_push_private to service_role;

create table live_push_private.devices (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  endpoint text not null unique check (length(endpoint) between 1 and 2048),
  p256dh text not null,
  auth_secret text not null,
  generation bigint not null default 1,
  expires_at timestamptz not null,
  invalidated_at timestamptz
);

create table live_push_private.registrations (
  device_id uuid not null references live_push_private.devices(id) on delete cascade,
  live_id uuid not null references public.live_timetables(id) on delete cascade,
  stage_id uuid not null references public.live_timetable_stages(id) on delete cascade,
  projection_version bigint not null,
  day_position integer not null,
  stage_position integer not null,
  registered_at timestamptz not null default clock_timestamp(),
  primary key (device_id, live_id, projection_version, day_position, stage_position)
);

create table live_push_private.test_deliveries (
  notification_id uuid not null,
  device_id uuid not null references live_push_private.devices(id) on delete cascade,
  live_id uuid not null,
  stage_id uuid not null,
  projection_version bigint not null,
  management_revision bigint not null,
  device_generation bigint not null,
  registered_at timestamptz not null,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 3),
  next_attempt_at timestamptz not null,
  status text not null check (status in ('leased', 'retry', 'accepted', 'stopped')),
  primary key (notification_id, device_id)
);

create index test_deliveries_device_created_at
  on live_push_private.test_deliveries (device_id, created_at);
create index live_push_registrations_live
  on live_push_private.registrations (live_id, device_id);

alter table live_push_private.devices enable row level security;
alter table live_push_private.registrations enable row level security;
alter table live_push_private.test_deliveries enable row level security;
revoke all on all tables in schema live_push_private from public, anon, authenticated, service_role;

-- Public wrappers are service-only invokers. The private implementations
-- retain the existing ACLs on Live rows while using the same lock order.
create function live_push_private.manage(
  p_action text,
  p_public_id uuid,
  p_projection_version text,
  p_day integer,
  p_stage integer,
  p_token_hash text,
  p_endpoint text,
  p_p256dh text,
  p_auth_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  live_row public.live_timetables%rowtype;
  resolved_stage_id uuid;
  device live_push_private.devices%rowtype;
  is_registered boolean;
begin
  if p_action is null or p_action not in ('status', 'register', 'unregister') then
    raise exception 'invalid pilot action';
  end if;

  select * into live_row from public.live_timetables where public_id = p_public_id for update;
  select * into device from live_push_private.devices where token_hash = p_token_hash for update;

  if p_action = 'unregister' then
    delete from live_push_private.registrations as registration
    where registration.device_id = device.id and registration.live_id = live_row.id
      and registration.projection_version::text = p_projection_version
      and registration.day_position = p_day and registration.stage_position = p_stage;
    return jsonb_build_object('registered', false);
  end if;

  if not coalesce(live_row.is_published and live_row.public_view_enabled
    and live_row.projection_version::text = p_projection_version, false) then
    return jsonb_build_object('code', 'target_changed');
  end if;

  select stage.id into resolved_stage_id from public.live_timetable_stages as stage
  where stage.live_timetable_id = live_row.id and stage.projection_version = live_row.projection_version
    and stage.event_day_position = p_day and stage.position = p_stage;
  if resolved_stage_id is null then
    return jsonb_build_object('code', 'target_changed');
  end if;

  if p_action = 'status' then
    select exists (
      select from live_push_private.registrations as registration
      where registration.device_id = device.id and registration.stage_id = resolved_stage_id
    ) into is_registered;
    return jsonb_build_object(
      'registered', is_registered,
      'subscriptionCurrent', coalesce(is_registered and device.endpoint = p_endpoint
        and device.invalidated_at is null and device.expires_at > clock_timestamp(), false),
      'deviceId', case when is_registered then device.id end
    );
  end if;

  if not exists (
    select from live_push_private.registrations as registration
    where registration.device_id = device.id and registration.live_id = live_row.id
      and registration.projection_version = live_row.projection_version
      and device.expires_at > clock_timestamp() and device.invalidated_at is null
  ) and (
    select count(distinct registration.device_id)
    from live_push_private.registrations as registration
    join live_push_private.devices as existing on existing.id = registration.device_id
    where registration.live_id = live_row.id and registration.projection_version = live_row.projection_version
      and existing.expires_at > clock_timestamp() and existing.invalidated_at is null
  ) >= 4 then
    return jsonb_build_object('code', 'capacity');
  end if;

  begin
    insert into live_push_private.devices as existing (token_hash, endpoint, p256dh, auth_secret, expires_at)
    values (p_token_hash, p_endpoint, p_p256dh, p_auth_secret, clock_timestamp() + interval '7 days')
    on conflict (token_hash) do update
    set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth_secret = excluded.auth_secret,
      expires_at = excluded.expires_at, invalidated_at = null,
      generation = existing.generation + case when
        (existing.endpoint, existing.p256dh, existing.auth_secret)
          is distinct from (excluded.endpoint, excluded.p256dh, excluded.auth_secret)
        or existing.invalidated_at is not null or existing.expires_at <= clock_timestamp()
        then 1 else 0 end
    returning * into device;
  exception when unique_violation then
    return jsonb_build_object('code', 'subscription_unavailable');
  end;

  insert into live_push_private.registrations (device_id, live_id, stage_id, projection_version, day_position, stage_position)
  values (device.id, live_row.id, resolved_stage_id, live_row.projection_version, p_day, p_stage)
  on conflict do nothing;
  return jsonb_build_object('registered', true, 'subscriptionCurrent', true, 'deviceId', device.id);
end
$function$;

create function live_push_private.claim_test(
  p_public_id uuid, p_projection_version text, p_day integer, p_stage integer,
  p_device_id uuid, p_notification_id uuid, p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  live_row public.live_timetables%rowtype;
  device live_push_private.devices%rowtype;
  registration live_push_private.registrations%rowtype;
  delivery live_push_private.test_deliveries%rowtype;
  claimed_at timestamptz;
  target_workspace uuid;
begin
  select workspace_id into target_workspace from public.live_timetables where public_id = p_public_id;
  perform user_id from public.workspace_members
  where workspace_id = target_workspace and user_id = p_actor_id and role = 'owner' for share;
  if not found then
    return jsonb_build_object('status', 'no_candidate');
  end if;
  select * into live_row from public.live_timetables
  where public_id = p_public_id and workspace_id = target_workspace for update;
  select * into device from live_push_private.devices where id = p_device_id for update;
  select * into delivery from live_push_private.test_deliveries
  where notification_id = p_notification_id and device_id = p_device_id for update;
  claimed_at := clock_timestamp();
  select enrolled.* into registration from live_push_private.registrations as enrolled
  join public.live_timetable_stages as stage on stage.id = enrolled.stage_id
  where enrolled.device_id = device.id and enrolled.live_id = live_row.id
    and enrolled.projection_version = live_row.projection_version
    and enrolled.day_position = p_day and enrolled.stage_position = p_stage
    and stage.projection_version = live_row.projection_version;

  if not coalesce(live_row.is_published and live_row.public_view_enabled
    and live_row.projection_version::text = p_projection_version, false)
    or registration.device_id is null or device.invalidated_at is not null
    or device.expires_at <= claimed_at then
    return jsonb_build_object('status', 'no_candidate');
  end if;

  if delivery.notification_id is null then
    if (select count(*) from live_push_private.test_deliveries
        where device_id = p_device_id and created_at > claimed_at - interval '1 minute') >= 6 then
      return jsonb_build_object('status', 'rate_limited');
    end if;
    insert into live_push_private.test_deliveries (
      notification_id, device_id, live_id, stage_id, projection_version, management_revision,
      device_generation, registered_at, created_at, expires_at, next_attempt_at, status
    ) values (
      p_notification_id, p_device_id, live_row.id, registration.stage_id, live_row.projection_version,
      live_row.management_revision, device.generation, registration.registered_at, claimed_at,
      claimed_at + interval '3 minutes', claimed_at, 'retry'
    );
  elsif (delivery.live_id, delivery.stage_id, delivery.projection_version, delivery.management_revision,
      delivery.device_generation, delivery.registered_at)
    is distinct from (live_row.id, registration.stage_id, live_row.projection_version, live_row.management_revision,
      device.generation, registration.registered_at) then
    return jsonb_build_object('status', 'no_candidate');
  elsif delivery.status in ('accepted', 'stopped') then
    return jsonb_build_object('status', delivery.status);
  elsif delivery.attempts >= 3 or delivery.expires_at < claimed_at + interval '1 second' then
    return jsonb_build_object('status', 'exhausted');
  elsif delivery.next_attempt_at > claimed_at then
    return jsonb_build_object('status', 'waiting', 'nextAttemptAt', delivery.next_attempt_at);
  end if;

  update live_push_private.test_deliveries
  set attempts = attempts + 1, next_attempt_at = claimed_at + interval '20 seconds', status = 'leased'
  where notification_id = p_notification_id and device_id = p_device_id
  returning * into delivery;
  return jsonb_build_object(
    'status', 'claimed', 'attempt', delivery.attempts, 'expiresAt', delivery.expires_at,
    'leaseUntil', delivery.next_attempt_at,
    'subscription', jsonb_build_object('endpoint', device.endpoint,
      'keys', jsonb_build_object('p256dh', device.p256dh, 'auth', device.auth_secret))
  );
end
$function$;

create function live_push_private.finish_test(
  p_device_id uuid, p_notification_id uuid, p_attempt integer, p_outcome text, p_retry_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  delivery live_push_private.test_deliveries%rowtype;
  finished_at timestamptz;
  retry_at timestamptz;
  next_status text;
begin
  if p_outcome is null or p_outcome not in ('accepted', 'retry', 'stopped', 'invalidated') then
    raise exception 'invalid pilot outcome';
  end if;
  perform id from live_push_private.devices where id = p_device_id for update;
  select * into delivery from live_push_private.test_deliveries
  where notification_id = p_notification_id and device_id = p_device_id for update;
  if delivery.notification_id is null or delivery.status <> 'leased' or delivery.attempts <> p_attempt then
    return 'superseded';
  end if;

  finished_at := clock_timestamp();
  retry_at := greatest(p_retry_at, finished_at + interval '5 seconds');
  next_status := case
    when p_outcome = 'accepted' then 'accepted'
    when p_outcome = 'retry' and delivery.attempts < 3 and retry_at < delivery.expires_at - interval '1 second'
      then 'retry'
    else 'stopped'
  end;
  if p_outcome = 'invalidated' then
    update live_push_private.devices set invalidated_at = finished_at
    where id = p_device_id and generation = delivery.device_generation;
  end if;
  update live_push_private.test_deliveries
  set status = next_status, next_attempt_at = retry_at
  where notification_id = p_notification_id and device_id = p_device_id;
  return next_status;
end
$function$;

revoke all on function live_push_private.manage(text, uuid, text, integer, integer, text, text, text, text),
  live_push_private.claim_test(uuid, text, integer, integer, uuid, uuid, uuid),
  live_push_private.finish_test(uuid, uuid, integer, text, timestamptz) from public, anon, authenticated;
grant execute on function live_push_private.manage(text, uuid, text, integer, integer, text, text, text, text),
  live_push_private.claim_test(uuid, text, integer, integer, uuid, uuid, uuid),
  live_push_private.finish_test(uuid, uuid, integer, text, timestamptz) to service_role;

create function public.manage_live_push_pilot(
  p_action text, p_public_id uuid, p_projection_version text, p_day integer, p_stage integer,
  p_token_hash text, p_endpoint text, p_p256dh text, p_auth_secret text
)
returns jsonb language sql security invoker set search_path = ''
as $function$
  select live_push_private.manage(p_action, p_public_id, p_projection_version, p_day, p_stage,
    p_token_hash, p_endpoint, p_p256dh, p_auth_secret);
$function$;

create function public.claim_live_push_pilot_test(
  p_public_id uuid, p_projection_version text, p_day integer, p_stage integer,
  p_device_id uuid, p_notification_id uuid, p_actor_id uuid
)
returns jsonb language sql security invoker set search_path = ''
as $function$
  select live_push_private.claim_test(p_public_id, p_projection_version, p_day, p_stage,
    p_device_id, p_notification_id, p_actor_id);
$function$;

create function public.finish_live_push_pilot_test(
  p_device_id uuid, p_notification_id uuid, p_attempt integer, p_outcome text, p_retry_at timestamptz
)
returns text language sql security invoker set search_path = ''
as $function$
  select live_push_private.finish_test(p_device_id, p_notification_id, p_attempt, p_outcome, p_retry_at);
$function$;

revoke all on function public.manage_live_push_pilot(text, uuid, text, integer, integer, text, text, text, text),
  public.claim_live_push_pilot_test(uuid, text, integer, integer, uuid, uuid, uuid),
  public.finish_live_push_pilot_test(uuid, uuid, integer, text, timestamptz) from public, anon, authenticated;
grant execute on function public.manage_live_push_pilot(text, uuid, text, integer, integer, text, text, text, text),
  public.claim_live_push_pilot_test(uuid, text, integer, integer, uuid, uuid, uuid),
  public.finish_live_push_pilot_test(uuid, uuid, integer, text, timestamptz) to service_role;

notify pgrst, 'reload schema';
commit;
