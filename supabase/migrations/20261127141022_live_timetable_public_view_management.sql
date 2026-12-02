begin;

create function public.load_live_timetable_authorized_with_public_view(p_live_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  timetable jsonb;
  public_view_enabled boolean;
begin
  -- The original read locks the current membership and Live row through the
  -- end of this transaction. The extra flag belongs to the same DTO revision.
  timetable := public.load_live_timetable_authorized(p_live_id);
  if (timetable #>> '{permissions,canManage}')::boolean is true then
    select live.is_published and live.public_view_enabled into strict public_view_enabled
    from public.live_timetables as live
    where live.id = p_live_id;
  end if;
  return jsonb_build_object('timetable', timetable, 'publicViewEnabled', public_view_enabled);
end;
$$;

revoke all on function public.load_live_timetable_authorized_with_public_view(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.load_live_timetable_authorized_with_public_view(uuid)
  to authenticated;

-- The two Owner RPCs serialize on the same management revision as assignments.
-- Acquire locks in the established order: membership, Live, then Stage metadata.
create function public.update_live_timetable_visibility(
  p_live_id uuid,
  p_expected_management_revision text,
  p_progress_enabled boolean,
  p_public_view_enabled boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  target_workspace_id uuid;
  membership_role text;
  live_row public.live_timetables%rowtype;
  next_progress_enabled boolean;
  next_public_view_enabled boolean;
  changed_at timestamptz;
begin
  if caller_id is null then
    raise exception 'Live publication mutation requires authentication'
      using errcode = '42501';
  end if;
  if p_live_id is null
    or not public.is_live_timetable_revision_text(p_expected_management_revision)
    or (p_progress_enabled is null) = (p_public_view_enabled is null) then
    raise exception 'Live publication mutation arguments are invalid'
      using errcode = '22023';
  end if;

  select live.workspace_id into target_workspace_id
  from public.live_timetables as live
  where live.id = p_live_id;
  if target_workspace_id is null then
    raise exception 'Live Timetable was not found' using errcode = 'P0002';
  end if;

  select member.role into membership_role
  from public.workspace_members as member
  where member.workspace_id = target_workspace_id
    and member.user_id = caller_id
  for share;
  if membership_role is distinct from 'owner' then
    raise exception 'Only a Workspace owner can change Live publication'
      using errcode = '42501';
  end if;

  select live.* into live_row
  from public.live_timetables as live
  where live.id = p_live_id and live.workspace_id = target_workspace_id
  for update;
  if not found then
    raise exception 'Live Timetable changed during publication mutation' using errcode = '40001';
  end if;
  if live_row.management_revision <> p_expected_management_revision::bigint then
    raise exception 'Live management revision changed' using errcode = '40001';
  end if;
  if p_public_view_enabled is true and not live_row.is_published then
    raise exception 'Public viewing requires enabled Live progress' using errcode = '55000';
  end if;

  next_progress_enabled := coalesce(p_progress_enabled, live_row.is_published);
  -- A carried-over flag from a pre-upgrade inactive row never republishes it.
  next_public_view_enabled := case
    when not next_progress_enabled or not live_row.is_published then false
    else coalesce(p_public_view_enabled, live_row.public_view_enabled)
  end;

  if live_row.is_published is distinct from next_progress_enabled
    or live_row.public_view_enabled is distinct from next_public_view_enabled then
    changed_at := clock_timestamp();
    update public.live_timetables
    set is_published = next_progress_enabled,
        public_view_enabled = next_public_view_enabled,
        management_revision = management_revision + 1,
        updated_at = changed_at
    where id = p_live_id
    returning * into live_row;

    -- Reuse the existing Realtime notification. Stage CAS revisions and
    -- progress records are independent of management visibility.
    update public.live_timetable_stages
    set updated_at = changed_at
    where live_timetable_id = p_live_id;
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'liveId', live_row.id,
    'projectionVersion', live_row.projection_version::text,
    'managementRevision', live_row.management_revision::text,
    'isPublished', live_row.is_published,
    'publicViewEnabled', live_row.public_view_enabled
  );
end;
$$;

revoke all on function public.update_live_timetable_visibility(uuid, text, boolean, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.set_live_timetable_publication(
  p_live_id uuid,
  p_expected_management_revision text,
  p_published boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return public.update_live_timetable_visibility(
    p_live_id, p_expected_management_revision, p_published, null
  ) - 'publicViewEnabled';
end;
$$;

revoke all on function public.set_live_timetable_publication(uuid, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_live_timetable_publication(uuid, text, boolean)
  to authenticated;

create function public.set_live_timetable_public_view(
  p_live_id uuid,
  p_expected_management_revision text,
  p_enabled boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return public.update_live_timetable_visibility(
    p_live_id, p_expected_management_revision, null, p_enabled
  );
end;
$$;

revoke all on function public.set_live_timetable_public_view(uuid, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_live_timetable_public_view(uuid, text, boolean)
  to authenticated;

-- Keep this guard in sync with the follow-up check for previously applied #17.
-- A direct REVOKE does not remove EXECUTE inherited through another role.
do $$
declare
  signature text;
  authenticated_execute boolean;
  role_name text;
  function_oid oid;
begin
  for signature, authenticated_execute in
    select *
    from (values
      ('public.load_live_timetable_authorized_with_public_view(uuid)', true),
      ('public.set_live_timetable_public_view(uuid,text,boolean)', true),
      ('public.set_live_timetable_publication(uuid,text,boolean)', true),
      ('public.update_live_timetable_visibility(uuid,text,boolean,boolean)', false)
    ) as expected(function_signature, authenticated_can_execute)
  loop
    function_oid := pg_catalog.to_regprocedure(signature);
    if function_oid is null then
      raise exception 'Live public view management function is missing: %', signature
        using errcode = '55000';
    end if;

    foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
      if pg_catalog.has_function_privilege(role_name, function_oid, 'EXECUTE')
        is distinct from (role_name = 'authenticated' and authenticated_execute) then
        raise exception '% has unexpected EXECUTE on %', role_name, signature
          using errcode = '42501';
      end if;
    end loop;

    if exists (
      select 1
      from pg_catalog.pg_proc as routine
      cross join lateral pg_catalog.aclexplode(coalesce(
        routine.proacl,
        pg_catalog.acldefault('f', routine.proowner)
      )) as function_acl
      where routine.oid = function_oid
        and function_acl.grantee = 0
        and function_acl.privilege_type = 'EXECUTE'
    ) then
      raise exception 'PUBLIC retains EXECUTE on %', signature
        using errcode = '42501';
    end if;
  end loop;
end;
$$;

commit;
