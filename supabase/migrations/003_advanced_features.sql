-- ============================================================================
--  003_advanced_features.sql
--  Music Together — synchronized playback, voice notes, call signaling auth
--
--  DEPENDS ON: schema.sql (001) AND 002_security_hardening.sql.
--  Idempotent. NOT executed automatically — apply in the Supabase SQL Editor
--  after 002:
--    https://supabase.com/dashboard/project/zhhcgvoewrgrsgfyscgl/sql/new
--
--  Contents:
--   1. Versioned / controller-aware playback state + host|everyone mode
--   2. Atomic playback RPCs (transport + track selection + mode)
--   3. voice_notes metadata table + RLS + realtime
--   4. Private Storage bucket "room-voice-notes" + object RLS
--   5. Realtime (Broadcast/Presence/Postgres-Changes) channel authorization
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Playback state extensions
-- ----------------------------------------------------------------------------

alter table public.rooms
  add column if not exists playback_mode    text not null default 'host'
    check (playback_mode in ('host', 'everyone')),
  add column if not exists playback_version bigint not null default 0,
  add column if not exists controller_id    uuid references auth.users (id) on delete set null,
  add column if not exists controller_name  text,
  add column if not exists last_event_id    uuid;

-- ----------------------------------------------------------------------------
-- 2. Versioned transport update (play / pause / resume / seek)
--    Authorized by room playback_mode. Monotonic version + event id let
--    clients reject duplicate/outdated realtime payloads.
-- ----------------------------------------------------------------------------

create or replace function public.update_playback(
  p_room             uuid,
  p_video_id         text default null,
  p_title            text default null,
  p_is_playing       boolean default null,
  p_position         double precision default null,
  p_event_id         uuid default null,
  p_expected_version bigint default null
)
returns public.rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_room   public.rooms;
  v_host   boolean;
  v_member boolean;
  v_name   text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_room from public.rooms where id = p_room;
  if not found then
    raise exception 'Room not found' using errcode = 'P0002';
  end if;

  v_host   := v_room.created_by = v_uid;
  v_member := public.is_room_member(p_room);

  if not v_member then
    raise exception 'You are not a member of this room' using errcode = '42501';
  end if;

  if v_room.playback_mode = 'host' and not v_host then
    raise exception 'Only the host can control playback in this room'
      using errcode = '42501';
  end if;

  -- Duplicate event (client retried the same action): return current state.
  if p_event_id is not null and v_room.last_event_id = p_event_id then
    return v_room;
  end if;

  select display_name into v_name
  from public.room_members
  where room_id = p_room and user_id = v_uid
  limit 1;

  update public.rooms
  set current_video_id     = coalesce(p_video_id, current_video_id),
      current_video_title  = coalesce(p_title, current_video_title),
      is_playing           = coalesce(p_is_playing, is_playing),
      position_seconds     = case
                               when p_position is null then position_seconds
                               else greatest(p_position, 0)
                             end,
      playback_updated_at  = now(),
      playback_version     = playback_version + 1,
      controller_id        = v_uid,
      controller_name      = coalesce(v_name, 'Member'),
      last_event_id        = coalesce(p_event_id, last_event_id)
  where id = p_room
  returning * into v_room;

  return v_room;
end;
$$;

revoke execute on function public.update_playback(uuid, text, text, boolean, double precision, uuid, bigint)
  from public, anon;
grant  execute on function public.update_playback(uuid, text, text, boolean, double precision, uuid, bigint)
  to authenticated;

-- ----------------------------------------------------------------------------
-- 3. Switch permission mode (host only)
-- ----------------------------------------------------------------------------

create or replace function public.set_playback_mode(
  p_room uuid,
  p_mode text
)
returns public.rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_room public.rooms;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_mode not in ('host', 'everyone') then
    raise exception 'Invalid playback mode' using errcode = '23514';
  end if;

  select * into v_room from public.rooms where id = p_room;
  if not found then
    raise exception 'Room not found' using errcode = 'P0002';
  end if;
  if v_room.created_by <> v_uid then
    raise exception 'Only the host can change playback permissions'
      using errcode = '42501';
  end if;

  update public.rooms
  set playback_mode = p_mode
  where id = p_room
  returning * into v_room;

  return v_room;
end;
$$;

revoke execute on function public.set_playback_mode(uuid, text) from public, anon;
grant  execute on function public.set_playback_mode(uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Track selection — replace the 002 host-only version with a mode-aware,
--    versioned + atomic implementation (same signature).
-- ----------------------------------------------------------------------------

create or replace function public.set_now_playing(p_room uuid, p_item uuid)
returns public.rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_room   public.rooms;
  v_item   public.queue_items;
  v_host   boolean;
  v_member boolean;
  v_name   text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_room from public.rooms where id = p_room;
  if not found then
    raise exception 'Room not found' using errcode = 'P0002';
  end if;

  v_host   := v_room.created_by = v_uid;
  v_member := public.is_room_member(p_room);

  if not v_member then
    raise exception 'You are not a member of this room' using errcode = '42501';
  end if;
  if v_room.playback_mode = 'host' and not v_host then
    raise exception 'Only the host can change the track in this room'
      using errcode = '42501';
  end if;

  select * into v_item from public.queue_items
  where id = p_item and room_id = p_room and deleted_at is null;
  if not found then
    raise exception 'Track is not in this room queue' using errcode = 'P0002';
  end if;

  select display_name into v_name
  from public.room_members
  where room_id = p_room and user_id = v_uid
  limit 1;

  update public.queue_items
  set status = 'played'
  where room_id = p_room and status = 'playing';

  update public.queue_items
  set status = 'playing'
  where id = p_item;

  update public.rooms
  set current_video_id     = v_item.video_id,
      current_video_title  = v_item.title,
      is_playing           = true,
      position_seconds     = 0,
      playback_updated_at  = now(),
      playback_version     = playback_version + 1,
      controller_id        = v_uid,
      controller_name      = coalesce(v_name, 'Member'),
      last_event_id        = gen_random_uuid()
  where id = p_room
  returning * into v_room;

  return v_room;
end;
$$;

-- Grants from 002 already cover (uuid, uuid); re-assert for clarity.
revoke execute on function public.set_now_playing(uuid, uuid) from public, anon;
grant  execute on function public.set_now_playing(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 5. Voice note metadata (audio bytes live in Storage, never in Postgres)
-- ----------------------------------------------------------------------------

create table if not exists public.voice_notes (
  id               uuid primary key default gen_random_uuid(),
  room_id          uuid not null references public.rooms (id) on delete cascade,
  sender_id        uuid references auth.users (id) on delete set null,
  sender_name      text not null default 'Guest',
  storage_path     text not null,
  duration_seconds numeric(8,2) not null
                     check (duration_seconds > 0 and duration_seconds <= 300),
  mime_type        text not null default 'audio/webm',
  file_size_bytes  bigint check (file_size_bytes is null or file_size_bytes <= 10485760),
  waveform         jsonb,
  created_at       timestamptz not null default now(),
  deleted_at       timestamptz
);

create index if not exists voice_notes_room_created_idx
  on public.voice_notes (room_id, created_at);

alter table public.voice_notes enable row level security;

drop policy if exists "voice: members read" on public.voice_notes;
create policy "voice: members read"
  on public.voice_notes for select
  to authenticated
  using (public.is_room_member(room_id));

drop policy if exists "voice: members send" on public.voice_notes;
create policy "voice: members send"
  on public.voice_notes for insert
  to authenticated
  with check (
    public.is_room_member(room_id)
    and auth.uid() = sender_id
  );

drop policy if exists "voice: owner or host delete" on public.voice_notes;
create policy "voice: owner or host delete"
  on public.voice_notes for delete
  to authenticated
  using (
    public.is_room_member(room_id)
    and (
      sender_id = auth.uid()
      or exists (
        select 1 from public.rooms r
        where r.id = voice_notes.room_id and r.created_by = auth.uid()
      )
    )
  );

grant select, insert, delete on public.voice_notes to authenticated;

do $$
begin execute 'alter publication supabase_realtime add table public.voice_notes';
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- 6. Private Storage bucket for voice notes + object RLS
--    Path convention: {room_id}/{note_id}.{ext}
-- ----------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'room-voice-notes',
  'room-voice-notes',
  false,
  10485760, -- 10 MB
  array[
    'audio/webm', 'audio/webm;codecs=opus',
    'audio/ogg',  'audio/ogg;codecs=opus',
    'audio/mp4',  'audio/m4a', 'audio/mpeg', 'audio/wav', 'audio/x-wav'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Safe uuid parser for storage path segments.
create or replace function public.try_uuid(p text)
returns uuid
language sql
immutable
set search_path = public
as $$
  select case
    when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then p::uuid
    else null
  end;
$$;

revoke execute on function public.try_uuid(text) from public, anon;
grant  execute on function public.try_uuid(text) to authenticated;

-- Download / playback: only members of the room encoded in the first path part.
drop policy if exists "voice storage: members read" on storage.objects;
create policy "voice storage: members read"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'room-voice-notes'
    and public.is_room_member(
      public.try_uuid(split_part(name, '/', 1))
    )
  );

-- Upload: members only, into their room folder.
drop policy if exists "voice storage: members insert" on storage.objects;
create policy "voice storage: members insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'room-voice-notes'
    and public.is_room_member(
      public.try_uuid(split_part(name, '/', 1))
    )
  );

-- Delete: uploader or room host.
drop policy if exists "voice storage: owner or host delete" on storage.objects;
create policy "voice storage: owner or host delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'room-voice-notes'
    and (
      owner = auth.uid()
      or exists (
        select 1
        from public.rooms r
        where r.id = public.try_uuid(split_part(name, '/', 1))
          and r.created_by = auth.uid()
      )
    )
  );

-- ============================================================================
--  End 003. Realtime channel authorization lives in 004_realtime_authorization.sql
--  so it can be applied/troubleshot independently.
--
--  After applying 002 + 003 (+ 004 for voice calls), enable Anonymous sign-ins
--  (Auth -> Providers).
-- ============================================================================
