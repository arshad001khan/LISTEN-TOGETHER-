-- ============================================================================
--  004_realtime_authorization.sql
--  Music Together — Realtime channel authorization for voice-call signaling
--
--  DEPENDS ON: schema.sql + 002 + 003 (needs public.is_room_member / try_uuid).
--  Idempotent. NOT executed automatically.
--
--  Why a separate file?
--    These policies target the managed `realtime.messages` table. Keeping them
--    isolated means the core tables/storage in 002/003 can be applied even if
--    a project's Realtime version differs.
--
--  Channel model:
--    room:{roomId}  -> Postgres Changes (chat/queue/playback/members/notes).
--                      Row data is authorized by the table RLS policies; the
--                      client subscribes to this as a normal channel.
--    call:{roomId}  -> PRIVATE Broadcast + Presence for WebRTC signaling.
--                      This file authorizes join/send via realtime.messages.
--
--  Dashboard setting (optional hardening):
--    Realtime -> Settings -> "Allow public access".
--    - Left ENABLED (default): the app works; the private call channel is
--      still RLS-checked and isolated from public same-name channels.
--    - DISABLED: every channel must be private and pass these policies. The
--      room data channel must then also be created with { config:{ private:true } }
--      (the SELECT policy below already covers room: topics).
--
--  NOTE: RLS is already enabled on realtime.messages by Supabase. Do NOT run
--  ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY — it aborts.
-- ============================================================================

-- Allow members to join (SELECT) room/call topics. No extension filter so the
-- policy also covers private Postgres-Changes channels if you switch to them.
drop policy if exists "realtime: room members can join room/call topics"
  on realtime.messages;
create policy "realtime: room members can join room/call topics"
  on realtime.messages for select
  to authenticated
  using (
    split_part((select realtime.topic()), ':', 1) in ('room', 'call')
    and public.is_room_member(
      public.try_uuid(split_part((select realtime.topic()), ':', 2))
    )
  );

-- Only call topics accept client Broadcast/Presence writes (signaling).
drop policy if exists "realtime: members can signal/presence in call topics"
  on realtime.messages;
create policy "realtime: members can signal/presence in call topics"
  on realtime.messages for insert
  to authenticated
  with check (
    split_part((select realtime.topic()), ':', 1) = 'call'
    and realtime.messages.extension in ('broadcast', 'presence')
    and public.is_room_member(
      public.try_uuid(split_part((select realtime.topic()), ':', 2))
    )
  );

-- ============================================================================
--  End 004.
-- ============================================================================
