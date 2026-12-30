-- ============================================================================
--  Music Together — initial schema
--  Project ref: zhhcgvoewrgrsgfyscgl
--
--  HOW TO RUN:
--    1. Open https://supabase.com/dashboard/project/zhhcgvoewrgrsgfyscgl/sql/new
--    2. Paste this entire file
--    3. Click "Run" (or press Ctrl/Cmd + Enter)
--
--  Safe to run more than once: tables/policies/triggers are created with
--  IF NOT EXISTS / DROP ... IF EXISTS patterns.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------

-- Public profile for every auth user. A trigger creates the row on sign-up.
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Music fan',
  avatar_url   text,
  created_at   timestamptz not null default now()
);

-- A listening room. Current playback state lives here so every member can
-- subscribe to it through Supabase Realtime.
create table if not exists public.rooms (
  id                  uuid primary key default gen_random_uuid(),
  code                text not null unique,
  name                text not null check (char_length(name) between 1 and 80),
  description         text check (char_length(description) <= 300),
  created_by          uuid references auth.users (id) on delete set null,
  is_active           boolean not null default true,

  -- "Now playing" state (host updates these)
  current_video_id    text,
  current_video_title text,
  is_playing          boolean not null default false,
  position_seconds    double precision not null default 0,
  playback_updated_at timestamptz,

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists rooms_active_created_idx
  on public.rooms (is_active, created_at desc);

-- People who have joined a room.
create table if not exists public.room_members (
  id           uuid primary key default gen_random_uuid(),
  room_id      uuid not null references public.rooms (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  display_name text not null default 'Guest',
  role         text not null default 'member'
                 check (role in ('host', 'member')),
  joined_at    timestamptz not null default now(),
  unique (room_id, user_id)
);

create index if not exists room_members_room_idx on public.room_members (room_id);
create index if not exists room_members_user_idx on public.room_members (user_id);

-- YouTube videos queued in a room.
create table if not exists public.queue_items (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.rooms (id) on delete cascade,
  video_id      text not null,
  title         text not null default 'Unknown track',
  channel_title text,
  thumbnail_url text,
  added_by      uuid references auth.users (id) on delete set null,
  added_by_name text not null default 'Guest',
  status        text not null default 'queued'
                  check (status in ('queued', 'playing', 'played', 'skipped')),
  created_at    timestamptz not null default now()
);

create index if not exists queue_items_room_created_idx
  on public.queue_items (room_id, created_at);
create index if not exists queue_items_room_status_idx
  on public.queue_items (room_id, status);

-- Room chat.
create table if not exists public.messages (
  id           uuid primary key default gen_random_uuid(),
  room_id      uuid not null references public.rooms (id) on delete cascade,
  user_id      uuid references auth.users (id) on delete set null,
  display_name text not null default 'Guest',
  content      text not null check (char_length(content) between 1 and 500),
  created_at   timestamptz not null default now()
);

create index if not exists messages_room_created_idx
  on public.messages (room_id, created_at);

-- ----------------------------------------------------------------------------
-- 2. Helper functions
-- ----------------------------------------------------------------------------

-- Keep rooms.updated_at fresh.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists rooms_touch_updated_at on public.rooms;
create trigger rooms_touch_updated_at
  before update on public.rooms
  for each row execute function public.touch_updated_at();

-- Create a profile row automatically whenever a user signs up
-- (works for email sign-ups and anonymous guests).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), 'Music fan'),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- RLS helper: is the current user a member of the given room?
-- SECURITY DEFINER so the check does not recurse through room_members RLS.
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
  );
$$;

-- ----------------------------------------------------------------------------
-- 3. Row Level Security
-- ----------------------------------------------------------------------------

alter table public.profiles     enable row level security;
alter table public.rooms        enable row level security;
alter table public.room_members enable row level security;
alter table public.queue_items  enable row level security;
alter table public.messages     enable row level security;

-- ---- profiles --------------------------------------------------------------
drop policy if exists "profiles: anyone signed in can read" on public.profiles;
create policy "profiles: anyone signed in can read"
  on public.profiles for select
  to authenticated
  using (true);

drop policy if exists "profiles: insert own" on public.profiles;
create policy "profiles: insert own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- ---- rooms -----------------------------------------------------------------
-- Every signed-in user can browse active rooms (the lobby list).
drop policy if exists "rooms: authenticated read" on public.rooms;
create policy "rooms: authenticated read"
  on public.rooms for select
  to authenticated
  using (true);

-- A user can only create a room owned by themselves.
drop policy if exists "rooms: creator insert" on public.rooms;
create policy "rooms: creator insert"
  on public.rooms for insert
  to authenticated
  with check (auth.uid() = created_by);

-- Only the host (creator) can change playback state / room details.
-- To let every member control playback instead, replace both policies with
-- using (public.is_room_member(id)) / with check (public.is_room_member(id)).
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

-- ---- room_members ----------------------------------------------------------
drop policy if exists "members: authenticated read" on public.room_members;
create policy "members: authenticated read"
  on public.room_members for select
  to authenticated
  using (true);

drop policy if exists "members: join as self" on public.room_members;
create policy "members: join as self"
  on public.room_members for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "members: update own row" on public.room_members;
create policy "members: update own row"
  on public.room_members for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "members: leave (delete own row)" on public.room_members;
create policy "members: leave (delete own row)"
  on public.room_members for delete
  to authenticated
  using (auth.uid() = user_id);

-- ---- queue_items -----------------------------------------------------------
drop policy if exists "queue: members read" on public.queue_items;
create policy "queue: members read"
  on public.queue_items for select
  to authenticated
  using (public.is_room_member(room_id));

drop policy if exists "queue: members add" on public.queue_items;
create policy "queue: members add"
  on public.queue_items for insert
  to authenticated
  with check (
    public.is_room_member(room_id)
    and auth.uid() = added_by
  );

drop policy if exists "queue: members update" on public.queue_items;
create policy "queue: members update"
  on public.queue_items for update
  to authenticated
  using (public.is_room_member(room_id))
  with check (public.is_room_member(room_id));

drop policy if exists "queue: owner or host delete" on public.queue_items;
create policy "queue: owner or host delete"
  on public.queue_items for delete
  to authenticated
  using (
    public.is_room_member(room_id)
    and (
      added_by = auth.uid()
      or exists (
        select 1 from public.rooms r
        where r.id = queue_items.room_id
          and r.created_by = auth.uid()
      )
    )
  );

-- ---- messages --------------------------------------------------------------
drop policy if exists "messages: members read" on public.messages;
create policy "messages: members read"
  on public.messages for select
  to authenticated
  using (public.is_room_member(room_id));

drop policy if exists "messages: members send" on public.messages;
create policy "messages: members send"
  on public.messages for insert
  to authenticated
  with check (
    public.is_room_member(room_id)
    and auth.uid() = user_id
  );

drop policy if exists "messages: author or host delete" on public.messages;
create policy "messages: author or host delete"
  on public.messages for delete
  to authenticated
  using (
    public.is_room_member(room_id)
    and (
      user_id = auth.uid()
      or exists (
        select 1 from public.rooms r
        where r.id = messages.room_id
          and r.created_by = auth.uid()
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Table privileges (RLS still decides which rows are accessible)
-- ----------------------------------------------------------------------------

grant usage on schema public to anon, authenticated;

grant select on all tables in schema public to anon, authenticated;
grant insert, update, delete on all tables in schema public to authenticated;

grant usage, select on all sequences in schema public to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. Realtime — broadcast row changes for these tables
-- ----------------------------------------------------------------------------

do $$
begin
  execute 'alter publication supabase_realtime add table public.rooms';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table public.room_members';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table public.queue_items';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table public.messages';
exception when duplicate_object then null;
end $$;

-- ============================================================================
--  Done! Next steps:
--   * Authentication -> Providers -> enable "Anonymous sign-ins"
--     (so visitors can join with just a display name)
--   * Run: npm run dev
-- ============================================================================
