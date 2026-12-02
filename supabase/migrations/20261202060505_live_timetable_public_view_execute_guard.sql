begin;

-- Recheck #17's EXECUTE contract for databases that applied its original form.
-- This migration changes neither role membership nor grants.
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
