-- ============================================================================
--  verify_install.sql — READ-ONLY migration health check
--  Paste into the Supabase SQL Editor and Run. It changes nothing.
--  Every row should report OK. If anything says MISSING, re-run that migration.
-- ============================================================================

-- 1) Columns added by 002 / 003
select 'column' as kind, t.table_name || '.' || c.column_name as object,
       case when c.column_name is not null then 'OK' else 'MISSING' end as status
from (values
  ('public','rooms','is_private'),
  ('public','room_members','left_at'),
  ('public','queue_items','deleted_at'),
  ('public','messages','deleted_at'),
  ('public','rooms','playback_mode'),
  ('public','rooms','playback_version'),
  ('public','rooms','controller_id'),
  ('public','rooms','last_event_id')
) as t(table_schema, table_name, column_name)
left join information_schema.columns c
  on c.table_schema = t.table_schema
 and c.table_name = t.table_name
 and c.column_name = t.column_name
union all
-- 2) Tables
select 'table', 'public.' || x.table_name,
       case when to_regclass('public.' || x.table_name) is not null then 'OK' else 'MISSING' end
from (values ('voice_notes')) as x(table_name)
union all
-- 3) RPC functions
select 'function', 'public.' || p.proname,
       case when p.oid is not null then 'OK' else 'MISSING' end
from (values
  ('create_room'), ('join_room_with_code'), ('leave_room'),
  ('remove_queue_item'), ('set_now_playing'),
  ('update_playback'), ('set_playback_mode')
) as f(proname)
left join pg_proc p on p.proname = f.proname
  and p.pronamespace = 'public'::regnamespace
union all
-- 4) Storage bucket
select 'storage_bucket', 'room-voice-notes',
       case when exists (select 1 from storage.buckets where id = 'room-voice-notes')
            then 'OK' else 'MISSING' end
union all
-- 5) Realtime publication membership
select 'realtime_table', 'supabase_realtime:' || x.tbl,
       case when exists (
         select 1 from pg_publication_tables pt
         where pt.pubname = 'supabase_realtime' and pt.tablename = x.tbl
       ) then 'OK' else 'MISSING' end
from (values ('rooms'),('room_members'),('queue_items'),('messages'),('voice_notes')) as x(tbl)
order by kind, object;

-- 6) RLS enabled on every app table (all should be true)
select relname as table_name, relrowsecurity as rls_enabled
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in ('profiles','rooms','room_members','queue_items','messages','voice_notes')
order by relname;

-- 7) Count of RLS policies per table (sanity: rooms/room_members/queue_items/messages > 0)
select tablename, count(*) as policy_count
from pg_policies
where schemaname = 'public'
group by tablename
order by tablename;
