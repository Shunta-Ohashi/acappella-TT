\set ON_ERROR_STOP on
-- Synthetic rows on the #16 schema, before applying #17. Run only in the
-- dedicated disposable database. The fixture is kept for the upgrade test.
begin;

insert into auth.users (id, email) values
  ('78200000-0000-4000-8000-000000000001', 'owner@public-view.invalid'),
  ('78200000-0000-4000-8000-000000000002', 'editor@public-view.invalid'),
  ('78200000-0000-4000-8000-000000000003', 'viewer@public-view.invalid'),
  ('78200000-0000-4000-8000-000000000004', 'outsider@public-view.invalid');
insert into public.workspaces (id, name) values
  ('78200000-0000-4000-8000-000000000010', 'Public View SQL Fixture'),
  ('78200000-0000-4000-8000-000000000011', 'Other SQL Workspace');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('78200000-0000-4000-8000-000000000010', '78200000-0000-4000-8000-000000000001', 'owner'),
  ('78200000-0000-4000-8000-000000000010', '78200000-0000-4000-8000-000000000002', 'editor'),
  ('78200000-0000-4000-8000-000000000010', '78200000-0000-4000-8000-000000000003', 'viewer'),
  ('78200000-0000-4000-8000-000000000011', '78200000-0000-4000-8000-000000000004', 'owner');

insert into public.cloud_events (workspace_id, event_id, event_name, event_snapshot) values (
  '78200000-0000-4000-8000-000000000010', 'public-view-fixture', 'Public View SQL Fixture',
  '{
    "format":"acappella-tt-cloud-event","version":1,"appState":{
      "version":5,"members":[],"bands":[],"eventDays":[],"stages":[],"sections":[],
      "eventMembers":[],"eventMemberDays":[],"eventBands":[],"scheduleItems":[],
      "paAssignments":[],"dutyTypes":[],"dutyAssignments":[],"timetableLocks":[],
      "timetableOrderConstraints":[],
      "events":[{"id":"public-view-fixture","name":"Public View SQL Fixture","timeZone":"Asia/Tokyo",
        "validationPolicy":{"minimumGapBands":1,"minimumRestMinutes":10},"performanceSlotMinutes":[10]}]
    }
  }'
);
insert into public.live_timetables (
  id, public_id, workspace_id, event_id, event_name, time_zone, event_days,
  source_event_revision, source_snapshot_fingerprint, management_revision,
  is_published, public_view_enabled
)
select
  '78200000-0000-4000-8000-000000000020',
  '78200000-0000-4000-8000-000000000021',
  workspace_id, event_id, event_name, 'Asia/Tokyo',
  '[{"sourceEventDayId":"day-a","date":"2026-11-27","label":null,"position":0}]',
  revision, encode(extensions.digest(event_snapshot::text, 'sha256'), 'hex'),
  9007199254740993, false, true
from public.cloud_events
where workspace_id = '78200000-0000-4000-8000-000000000010'
  and event_id = 'public-view-fixture';
-- #16 allowed a latent opt-in while Live progress was off. The upgraded read
-- must handle this row and turning progress on must clear that old opt-in.

insert into public.live_timetable_stages (
  id, workspace_id, live_timetable_id, source_event_day_id, event_day_position,
  source_stage_id, name, position, planned_start_time, sections, projection_version,
  revision, progress_status
) values (
  '78200000-0000-4000-8000-000000000030', '78200000-0000-4000-8000-000000000010',
  '78200000-0000-4000-8000-000000000020', 'day-a', 0, 'stage-a', 'Stage A', 0, '10:00',
  '[{"sourceSectionId":"section-a","name":"Synthetic Section","position":0,"plannedStartTime":"10:00","plannedEndTime":"10:10"}]',
  1, 3, 'completed'
);
insert into public.live_timetable_entries (
  workspace_id, live_timetable_id, stage_id, source_schedule_item_id, source_section_id,
  kind, position, display_name, planned_start_minute, planned_end_minute,
  status, actual_started_at, actual_ended_at, started_by, ended_by
) values (
  '78200000-0000-4000-8000-000000000010', '78200000-0000-4000-8000-000000000020',
  '78200000-0000-4000-8000-000000000030', 'item-a', 'section-a', 'performance', 0,
  'Synthetic Band', 600, 610, 'completed', '2026-11-27 01:00:00+00', '2026-11-27 01:10:00+00',
  '78200000-0000-4000-8000-000000000002', '78200000-0000-4000-8000-000000000002'
);
insert into public.live_timetable_stage_operators (
  workspace_id, live_timetable_id, stage_id, user_id, granted_role, granted_authorization_epoch
)
select workspace_id, '78200000-0000-4000-8000-000000000020',
  '78200000-0000-4000-8000-000000000030', user_id, role, authorization_epoch
from public.workspace_members
where workspace_id = '78200000-0000-4000-8000-000000000010'
  and user_id = '78200000-0000-4000-8000-000000000002';

commit;
