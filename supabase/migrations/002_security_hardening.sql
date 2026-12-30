-- ============================================================================
--  002_security_hardening.sql
--  Music Together — security remediation for findings F-01 … F-12
--
--  DEPENDS ON: supabase/schema.sql (the 001 baseline).
--  This file is idempotent and safe to run more than once.
--
--  It is NOT executed automatically. Apply it in the Supabase SQL Editor
--  AFTER schema.sql:
--    https://supabase.com/dashboard/project/zhhcgvoewrgrsgfyscgl/sql/new
--
--  What it changes (summary):
--   F-01/F-02  server-side create_room / join_room_with_code RPCs, private
--              room visibility, scoped room reads, no direct room/member writes
--   F-03       membership reads restricted to members / the user themselves
--   F-04       membership role/user_id locked (column grants + trigger)
--   F-05       unrestricted queue UPDATE removed; atomic host playback RPC;
--              identity columns protected
--   F-06       member / message / queue abuse limits
--   F-07       profiles visible to self only
--   F-08       soft-delete columns for realtime-safe removals (NO replica
--              identity full)
--   F-09       fixed search_path + EXECUTE grants on helper functions
--   F-11       server-generated codes + immutable room code/host
--   F-12       atomic playback (see also 003 for versioned sync)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. New columns required by the hardening (added before functions use them)
-- ----------------------------------------------------------------------------

alter table public.rooms
  add column if not exists is_private boolean not null default false;

alter table public.room_members
  add column if not exists left_at timestamptz;

alter table public.queue_items
  add column if not exists deleted_at timestamptz;

alter table public.messages
  add column if not exists deleted_at timestamptz;

-- ----------------------------------------------------------------------------
-- 1. Helper: membership check now excludes soft-left members
--    (replaces the baseline function; same signature so policies keep working)
-- ----------------------------------------------------------------------------

create or replace function public.is_room_member(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.room_members m
    where m.room_id = p_room_id
      and m.user_id = auth.uid()
      and m.left_at is null
  );
$$;

revoke execute on function public.is_room_member(uuid) from public, anon;
grant  execute on function public.is_room_member(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 2. Trigger helpers (fixed search_path, identity protection, abuse limits)
-- ----------------------------------------------------------------------------

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Prevent role / user_id tampering on membership rows (F-04).
create or replace function public.protect_room_members_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.user_id is distinct from old.user_id
     or new.role is distinct from old.role then
    raise exception 'Membership identity and role cannot be modified'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists room_members_protect_identity on public.room_members;
create trigger room_members_protect_identity
  before update on public.room_members
  for each row execute function public.protect_room_members_identity();

-- Prevent queue identity-column tampering (F-05).
create or replace function public.protect_queue_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.room_id  is distinct from old.room_id
     or new.added_by is distinct from old.added_by
     or new.video_id is distinct from old.video_id then
    raise exception 'Queue item identity fields cannot be modified'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists queue_items_protect_identity on public.queue_items;
create trigger queue_items_protect_identity
  before update on public.queue_items
  for each row execute function public.protect_queue_identity();

-- Prevent room id / code / host changes (F-11).
create or replace function public.protect_rooms_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.id         is distinct from old.id
     or new.code       is distinct from old.code
     or new.created_by is distinct from old.created_by then
    raise exception 'Room id, invite code and host cannot be modified'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists rooms_protect_identity on public.rooms;
create trigger rooms_protect_identity
  before update on public.rooms
  for each row execute function public.protect_rooms_identity();

-- Room capacity (F-06). Idempotent for upsert/rejoin of an existing member.
create or replace function public.enforce_room_member_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_active integer;
  v_max constant integer := 50;
begin
  -- ON CONFLICT DO UPDATE path: the member already exists, allow the update.
  if exists (
    select 1 from public.room_members
    where room_id = new.room_id and user_id = new.user_id
  ) then
    return new;
  end if;

  select count(*) into v_active
  from public.room_members
  where room_id = new.room_id and left_at is null;

  if v_active >= v_max then
    raise exception 'This room is full (maximum % members).', v_max
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists room_members_member_limit on public.room_members;
create trigger room_members_member_limit
  before insert on public.room_members
  for each row execute function public.enforce_room_member_limit();

-- Chat flood protection: max 30 messages / 60 s / user / room (F-06).
create or replace function public.enforce_message_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_recent integer;
  v_max constant integer := 30;
  v_window constant interval := interval '60 seconds';
begin
  select count(*) into v_recent
  from public.messages
  where room_id = new.room_id
    and user_id = new.user_id
    and created_at > now() - v_window;

  if v_recent >= v_max then
    raise exception 'You are sending messages too quickly (max % per minute).', v_max
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists messages_rate_limit on public.messages;
create trigger messages_rate_limit
  before insert on public.messages
  for each row execute function public.enforce_message_rate_limit();

-- Queue flood protection: max 25 active tracks / user / room (F-06).
create or replace function public.enforce_queue_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_active integer;
  v_max constant integer := 25;
begin
  select count(*) into v_active
  from public.queue_items
  where room_id = new.room_id
    and added_by = new.added_by
    and deleted_at is null
    and status in ('queued', 'playing');

  if v_active >= v_max then
    raise exception 'You have too many tracks in this room queue (max %).', v_max
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists queue_items_limit on public.queue_items;
create trigger queue_items_limit
  before insert on public.queue_items
  for each row execute function public.enforce_queue_limit();

-- ----------------------------------------------------------------------------
-- 3. Profiles (F-07): users can read only their own profile
-- ----------------------------------------------------------------------------

drop policy if exists "profiles: anyone signed in can read" on public.profiles;
drop policy if exists "profiles: own read" on public.profiles;
create policy "profiles: own read"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

-- ----------------------------------------------------------------------------
-- 4. Rooms (F-01/F-02/F-11): scoped reads; writes only via RPC / host update
-- ----------------------------------------------------------------------------

drop policy if exists "rooms: authenticated read" on public.rooms;
drop policy if exists "rooms: scoped read" on public.rooms;
create policy "rooms: scoped read"
  on public.rooms for select
  to authenticated
  using (
    created_by = auth.uid()
    or public.is_room_member(id)
    or is_private = false
  );

-- Room creation moves to create_room() RPC.
drop policy if exists "rooms: creator insert" on public.rooms;

-- Host-only update/delete remain (playback columns are additionally protected
-- by column grants below; 003 introduces the versioned playback RPC).
drop policy if exists "rooms: host update" on public.rooms;
create policy "rooms: host update"
  on public.rooms for update
  to authenticated
  using (auth.uid() = created_by)
  with check (auth.uid() = created_by);

drop policy if exists "rooms: host delete" on public.rooms;
create policy "rooms: host delete"
  on public.rooms for delete
  to authenticated
  using (auth.uid() = created_by);

-- Revoke broad table writes, then grant only the columns the host UI uses.
revoke insert, update on public.rooms from authenticated;
grant  update (
  name, description, is_active,
  current_video_id, current_video_title,
  is_playing, position_seconds, playback_updated_at,
  updated_at
) on public.rooms to authenticated;
-- DELETE stays granted (host policy decides rows).

-- ----------------------------------------------------------------------------
-- 5. Room members (F-01/F-03/F-04): scoped reads; join/leave via RPC
-- ----------------------------------------------------------------------------

drop policy if exists "members: authenticated read" on public.room_members;
drop policy if exists "members: room-scoped read" on public.room_members;
create policy "members: room-scoped read"
  on public.room_members for select
  to authenticated
  using (user_id = auth.uid() or public.is_room_member(room_id));

-- Direct join / role edit / leave-delete are removed in favour of RPCs.
drop policy if exists "members: join as self" on public.room_members;
drop policy if exists "members: update own row" on public.room_members;
drop policy if exists "members: leave (delete own row)" on public.room_members;

revoke insert, update, delete on public.room_members from authenticated;
-- Users may edit only their display name; role/user_id are column-blocked and
-- trigger-blocked.
grant update (display_name) on public.room_members to authenticated;

drop policy if exists "members: update own display name" on public.room_members;
create policy "members: update own display name"
  on public.room_members for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 6. Queue (F-05): keep member read/add + owner/host delete; remove UPDATE
-- ----------------------------------------------------------------------------

drop policy if exists "queue: members update" on public.queue_items;

-- The baseline read/add/delete policies are retained:
--   queue: members read        -> is_room_member(room_id)
--   queue: members add         -> is_room_member + added_by = auth.uid()
--   queue: owner or host delete
revoke update on public.queue_items from authenticated;

-- ----------------------------------------------------------------------------
-- 7. Messages: no direct UPDATE (immutable except soft delete / author delete)
-- ----------------------------------------------------------------------------

revoke update on public.messages from authenticated;

-- ----------------------------------------------------------------------------
-- 8. RPC: create a room with a server-generated code + host membership
-- ----------------------------------------------------------------------------

create or replace function public.create_room(
  p_name         text,
  p_description  text default null,
  p_display_name text default 'Guest',
  p_is_private   boolean default false
)
returns public.rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_room      public.rooms;
  v_code      text;
  v_alphabet  constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- 32 chars
  v_attempts  integer := 0;
  v_name      text := trim(coalesce(p_name, ''));
  v_desc      text := nullif(trim(coalesce(p_description, '')), '');
  v_display   text := left(coalesce(nullif(trim(p_display_name), ''), 'Guest'), 40);
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    raise exception 'Room name must be between 1 and 80 characters'
      using errcode = '23514';
  end if;
  if v_desc is not null and char_length(v_desc) > 300 then
    raise exception 'Description must be at most 300 characters'
      using errcode = '23514';
  end if;

  -- Generate a collision-free 6-character code server-side (F-11).
  -- Uses core random() so it works under the locked search_path (the pgcrypto
  -- schema is not on the function's search_path).
  loop
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(
        v_alphabet,
        1 + floor(random() * length(v_alphabet))::int,
        1
      );
    end loop;

    begin
      insert into public.rooms (code, name, description, created_by, is_private)
      values (v_code, v_name, v_desc, v_uid, coalesce(p_is_private, false))
      returning * into v_room;
      exit;
    exception
      when unique_violation then
        v_attempts := v_attempts + 1;
        if v_attempts >= 10 then
          raise exception 'Could not allocate a unique room code, try again';
        end if;
    end;
  end loop;

  insert into public.room_members (room_id, user_id, display_name, role)
  values (v_room.id, v_uid, v_display, 'host')
  on conflict (room_id, user_id) do nothing;

  return v_room;
end;
$$;

revoke execute on function public.create_room(text, text, text, boolean)
  from public, anon;
grant  execute on function public.create_room(text, text, text, boolean)
  to authenticated;

-- ----------------------------------------------------------------------------
-- 9. RPC: join by invite code (the only way to join; F-01)
-- ----------------------------------------------------------------------------

create or replace function public.join_room_with_code(
  p_code         text,
  p_display_name text default 'Guest'
)
returns public.rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_room    public.rooms;
  v_code    text := upper(regexp_replace(coalesce(p_code, ''), '\s+', '', 'g'));
  v_display text := left(coalesce(nullif(trim(p_display_name), ''), 'Guest'), 40);
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if char_length(v_code) < 4 then
    raise exception 'Enter a valid invite code' using errcode = '23514';
  end if;

  select * into v_room
  from public.rooms
  where code = v_code and is_active = true;

  if not found then
    raise exception 'Invalid or inactive invite code' using errcode = 'P0002';
  end if;

  insert into public.room_members (room_id, user_id, display_name, role)
  values (v_room.id, v_uid, v_display, 'member')
  on conflict (room_id, user_id)
  do update set
    display_name = excluded.display_name,
    left_at = null,
    joined_at = now();

  return v_room;
end;
$$;

revoke execute on function public.join_room_with_code(text, text)
  from public, anon;
grant  execute on function public.join_room_with_code(text, text)
  to authenticated;

-- ----------------------------------------------------------------------------
-- 10. RPC: leave (soft delete so realtime UPDATE propagates; F-08)
-- ----------------------------------------------------------------------------

create or replace function public.leave_room(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return;
  end if;

  update public.room_members
  set left_at = now()
  where room_id = p_room_id
    and user_id = auth.uid()
    and left_at is null;
end;
$$;

revoke execute on function public.leave_room(uuid) from public, anon;
grant  execute on function public.leave_room(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 11. RPC: soft-remove a queue item (author or host; realtime-safe)
-- ----------------------------------------------------------------------------

create or replace function public.remove_queue_item(p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.queue_items;
  v_uid  uuid := auth.uid();
  v_host boolean;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_item from public.queue_items where id = p_item_id;
  if not found then
    return; -- already gone
  end if;

  select exists (
    select 1 from public.rooms r
    where r.id = v_item.room_id and r.created_by = v_uid
  ) into v_host;

  if v_item.added_by <> v_uid and not v_host then
    raise exception 'You can only remove your own requests (or be the host)'
      using errcode = '42501';
  end if;

  update public.queue_items
  set deleted_at = now(), status = 'skipped'
  where id = p_item_id;
end;
$$;

revoke execute on function public.remove_queue_item(uuid) from public, anon;
grant  execute on function public.remove_queue_item(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 12. RPC: atomic "play this track now" (host-only in 002; 003 makes it
--     mode-aware). Queue status + room playback commit together (F-05/F-12).
-- ----------------------------------------------------------------------------

create or replace function public.set_now_playing(p_room uuid, p_item uuid)
returns public.rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_room public.rooms;
  v_item public.queue_items;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_room from public.rooms where id = p_room;
  if not found then
    raise exception 'Room not found' using errcode = 'P0002';
  end if;
  if v_room.created_by <> v_uid then
    raise exception 'Only the host can control playback' using errcode = '42501';
  end if;

  select * into v_item from public.queue_items
  where id = p_item and room_id = p_room;
  if not found then
    raise exception 'Track is not in this room queue' using errcode = 'P0002';
  end if;

  update public.queue_items
  set status = 'played'
  where room_id = p_room and status = 'playing';

  update public.queue_items
  set status = 'playing'
  where id = p_item;

  update public.rooms
  set current_video_id = v_item.video_id,
      current_video_title = v_item.title,
      is_playing = true,
      position_seconds = 0,
      playback_updated_at = now()
  where id = p_room
  returning * into v_room;

  return v_room;
end;
$$;

revoke execute on function public.set_now_playing(uuid, uuid) from public, anon;
grant  execute on function public.set_now_playing(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 13. Realtime publication: ensure the four live tables are published.
--     IMPORTANT: do NOT add REPLICA IDENTITY FULL (audit F-08).
-- ----------------------------------------------------------------------------

do $$
begin execute 'alter publication supabase_realtime add table public.rooms';
exception when duplicate_object then null; end $$;

do $$
begin execute 'alter publication supabase_realtime add table public.room_members';
exception when duplicate_object then null; end $$;

do $$
begin execute 'alter publication supabase_realtime add table public.queue_items';
exception when duplicate_object then null; end $$;

do $$
begin execute 'alter publication supabase_realtime add table public.messages';
exception when duplicate_object then null; end $$;

-- ============================================================================
--  End 002. Apply 003_advanced_features.sql next.
-- ============================================================================
