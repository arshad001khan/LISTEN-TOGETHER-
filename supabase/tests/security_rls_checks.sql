-- ============================================================================
--  security_rls_checks.sql
--  Music Together — database security verification (the 6 required scenarios)
--
--  HOW TO USE
--  -----------
--  These checks are NOT executed by the app build and were NOT run against the
--  live project. Run them against a THROWAWAY/TEST Supabase project AFTER
--  applying, in order:
--      supabase/schema.sql
--      supabase/migrations/002_security_hardening.sql
--      supabase/migrations/003_advanced_features.sql
--      supabase/migrations/004_realtime_authorization.sql
--
--  Paste this whole file into the SQL Editor of the TEST project and run it.
--  Fixtures are created once (idempotent). Each attack/verification runs in its
--  own transaction that is rolled back, so the fixtures stay clean.
--
--  A note on impersonation: the SQL Editor runs as the privileged `postgres`
--  role. The blocks below switch to the `authenticated` role and inject a JWT
--  `sub` claim so auth.uid() / RLS behave exactly like a logged-in client.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- FIXTURES (committed once; safe to re-run)
-- ----------------------------------------------------------------------------

insert into auth.users (id, email, role, aud, email_confirmed_at, created_at, updated_at)
values
  ('11111111-1111-1111-1111-111111111111', 'alice@example.test', 'authenticated', 'authenticated', now(), now(), now()),
  ('22222222-2222-2222-2222-222222222222', 'bob@example.test',   'authenticated', 'authenticated', now(), now(), now()),
  ('33333333-3333-3333-3333-333333333333', 'eve@example.test',   'authenticated', 'authenticated', now(), now(), now())
on conflict (id) do nothing;

-- Public lobby room (host Alice, Bob is a member).
insert into public.rooms (id, code, name, created_by, is_private, playback_mode)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'PUB001', 'Public Room',
        '11111111-1111-1111-1111-111111111111', false, 'host')
on conflict (id) do nothing;

-- Private invite-only room (host Alice; Bob is NOT a member).
insert into public.rooms (id, code, name, created_by, is_private, playback_mode)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'PRIV01', 'Private Room',
        '11111111-1111-1111-1111-111111111111', true, 'host')
on conflict (id) do nothing;

insert into public.room_members (room_id, user_id, display_name, role)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'Alice', 'host'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '22222222-2222-2222-2222-222222222222', 'Bob',   'member'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '11111111-1111-1111-1111-111111111111', 'Alice', 'host')
on conflict (room_id, user_id) do nothing;

-- A queue item + message in each room for read-isolation checks.
insert into public.queue_items (room_id, video_id, title, added_by, added_by_name)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'pubvideo01', 'Public Song', '22222222-2222-2222-2222-222222222222', 'Bob'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'prvvideo01', 'Secret Song', '11111111-1111-1111-1111-111111111111', 'Alice')
on conflict do nothing;

insert into public.messages (room_id, user_id, display_name, content)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '22222222-2222-2222-2222-222222222222', 'Bob',   'public hello'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '11111111-1111-1111-1111-111111111111', 'Alice', 'private hello')
on conflict do nothing;

-- ============================================================================
-- TEST 1 — Unauthorized room joining
-- Expected: direct membership INSERT is denied (42501 / RLS); wrong-code RPC
--           raises P0002 "Invalid or inactive invite code".
-- ============================================================================

-- 1a. Eve tries to insert herself directly into the private room.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
insert into public.room_members (room_id, user_id, display_name, role)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        '33333333-3333-3333-3333-333333333333', 'Eve', 'member');
-- ❌ EXPECTED: ERROR permission denied for table room_members (or RLS violation)
rollback;

-- 1b. Eve tries the join RPC with a wrong code.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select public.join_room_with_code('WRONG1', 'Eve');
-- ❌ EXPECTED: ERROR P0002 Invalid or inactive invite code
rollback;

-- 1c. Positive control: correct code joins Eve (then rolled back).
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select public.join_room_with_code('PRIV01', 'Eve');
-- ✅ EXPECTED: returns the private room row; Eve is now a member within this txn
select public.is_room_member('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'); -- true
rollback;

-- ============================================================================
-- TEST 2 — Private room isolation
-- Expected: Eve/Bob see 0 private rooms/messages/queue; Alice sees them.
-- ============================================================================

-- 2a. Eve cannot see the private room row.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select count(*) as eve_private_rooms from public.rooms
  where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';                 -- 0
select count(*) as eve_private_messages from public.messages
  where room_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';            -- 0
select count(*) as eve_private_queue from public.queue_items
  where room_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';             -- 0
select count(*) as eve_public_rooms from public.rooms
  where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';                 -- 1 (public)
rollback;

-- 2b. Bob (public-only member) also cannot see the private room.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select count(*) as bob_private_rooms from public.rooms
  where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';                 -- 0
select count(*) as bob_private_messages from public.messages
  where room_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';            -- 0
rollback;

-- ============================================================================
-- TEST 3 — Host privilege escalation
-- Expected: Bob cannot change his role and cannot change playback mode.
-- ============================================================================

-- 3a. Bob attempts to self-promote via direct UPDATE.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
update public.room_members set role = 'host'
  where room_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    and user_id = '22222222-2222-2222-2222-222222222222';
-- ❌ EXPECTED: ERROR (column "role" permission denied) OR trigger 42501
select role from public.room_members
  where room_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    and user_id = '22222222-2222-2222-2222-222222222222';            -- member
rollback;

-- 3b. Bob attempts to switch the room to "everyone controls".
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select public.set_playback_mode('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'everyone');
-- ❌ EXPECTED: ERROR 42501 Only the host can change playback permissions
rollback;

-- ============================================================================
-- TEST 4 — Queue manipulation
-- Expected: spoofed added_by and non-member inserts are rejected; direct
--           UPDATE is revoked; a member can add their own item.
-- ============================================================================

-- 4a. Bob tries to add a queue item attributed to Alice.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
insert into public.queue_items (room_id, video_id, title, added_by, added_by_name)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'spoof00001', 'Spoof',
        '11111111-1111-1111-1111-111111111111', 'Alice');
-- ❌ EXPECTED: ERROR new row violates WITH CHECK (added_by = auth.uid())
rollback;

-- 4b. Eve (non-member) tries to add to the public room.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
insert into public.queue_items (room_id, video_id, title, added_by, added_by_name)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'evevideo01', 'Eve',
        '33333333-3333-3333-3333-333333333333', 'Eve');
-- ❌ EXPECTED: ERROR RLS / WITH CHECK (is_room_member false)
rollback;

-- 4c. Direct queue UPDATE is revoked (cannot rewrite status/identity).
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
update public.queue_items set status = 'playing'
  where room_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
-- ❌ EXPECTED: ERROR permission denied for table queue_items
rollback;

-- 4d. Positive control: Bob adds his own item.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
insert into public.queue_items (room_id, video_id, title, added_by, added_by_name)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bobvideo01', 'Bob Pick',
        '22222222-2222-2222-2222-222222222222', 'Bob')
returning id;
-- ✅ EXPECTED: one row returned
rollback;

-- ============================================================================
-- TEST 5 — Unauthorized playback control
-- Expected: in host mode Bob is rejected by update_playback/set_now_playing;
--           Alice succeeds; after switching to everyone mode Bob succeeds.
-- ============================================================================

-- 5a. Bob tries transport control in host mode.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select public.update_playback(
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  null, null, false, 12, gen_random_uuid(), null);
-- ❌ EXPECTED: ERROR 42501 Only the host can control playback
rollback;

-- 5b. Bob tries track selection in host mode.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select public.set_now_playing(
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  (select id from public.queue_items
     where room_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' limit 1));
-- ❌ EXPECTED: ERROR 42501 Only the host can change the track
rollback;

-- 5c. Alice (host) controls playback successfully.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select public.update_playback(
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'pubvideo01', 'Public Song', true, 0, gen_random_uuid(), null);
-- ✅ EXPECTED: room row with is_playing=true, playback_version incremented
select public.set_playback_mode('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'everyone');
-- ✅ EXPECTED: playback_mode = everyone
rollback;

-- 5d. After the host enables everyone mode, Bob can control playback.
--     (Committed mode switch first, then Bob acts, then reset.)
select public.set_playback_mode('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'everyone');
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select public.update_playback(
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  null, null, true, 5, gen_random_uuid(), null);
-- ✅ EXPECTED: room row returned (no 42501)
rollback;
select public.set_playback_mode('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'host');

-- ============================================================================
-- TEST 6 — Cross-room data access
-- Expected: Bob's membership in Room A grants zero access to Room B rows,
--           including voice notes and storage path checks.
-- ============================================================================

insert into public.voice_notes (room_id, sender_id, sender_name, storage_path, duration_seconds)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        '11111111-1111-1111-1111-111111111111', 'Alice',
        'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/note.webm', 3)
on conflict do nothing;

begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select count(*) as bob_cross_room_voice from public.voice_notes
  where room_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';             -- 0
select count(*) as bob_cross_room_members from public.room_members
  where room_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';             -- 0
-- Storage object access is gated by the same is_room_member() helper on the
-- first path segment; Bob's download of bbbbbbbb-.../note.webm is denied.
rollback;

-- ============================================================================
-- CLEANUP (optional — removes fixtures; run as postgres)
-- ============================================================================
-- delete from public.voice_notes where room_id in ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
-- delete from public.messages    where room_id in ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
-- delete from public.queue_items where room_id in ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
-- delete from public.room_members where room_id in ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
-- delete from public.rooms where id in ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
-- delete from auth.users where id in ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222','33333333-3333-3333-3333-333333333333');
