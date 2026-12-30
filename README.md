# 🎵 Music Together

A real-time shared listening room: create a room, share a code/link, queue YouTube
videos with synchronized playback, chat with emoji, send voice notes, and talk over
peer-to-peer voice — all backed by **Supabase** (Postgres + Auth + Realtime + Storage).

Built with **Vite + React 19** in JavaScript/JSX with hand-written CSS. The project is
**TypeScript-ready** (`tsconfig.json` + `src/vite-env.d.ts`, `checkJs: false`) and the
styles are plain CSS that can be migrated to Tailwind without changing the data layer.

---

## ✨ Features

### Synchronized playback
- Authoritative state in `rooms` (`current_video_id`, `position_seconds`, `is_playing`,
  `playback_updated_at`, `playback_version`, `controller_*`).
- All clients derive the expected position from the server timestamp and gently seek
  when drift exceeds thresholds (`src/lib/playback.js`).
- Play / pause / resume / seek / next / previous broadcast through versioned RPCs.
- Monotonic `playback_version` + `last_event_id` reject duplicate/outdated updates and
  prevent feedback loops (clients never broadcast periodic time).
- Two permission modes: **👑 Host only** and **👥 Everyone**; only the host switches mode.
- Volume is per-device and never synchronized.
- Autoplay-blocked browsers show a **“Play to join”** gesture overlay.

### Text chat
- Instant Realtime messages, display-name avatars, timestamps, emoji picker.
- Keyset pagination (“Load earlier”), plus **sending / failed / tap-to-retry** states.
- Rate limiting and length checks in the database.

### Voice notes
- `MediaRecorder` capture with live waveform + timer, preview before send.
- Audio bytes go to a **private Storage bucket `room-voice-notes`**; Postgres stores only
  metadata (`voice_notes` table: sender, room, `storage_path`, duration, waveform, size).
- Members-only download via Storage RLS; owners/hosts can delete.

### Live voice calls
- WebRTC **peer-to-peer mesh** (audio never touches Supabase).
- Private Realtime **Broadcast** channel for SDP/ICE signaling + **Presence** for roster/mute.
- Join/leave, mute/unmute, speaking indicator, remote audio elements, mic-permission errors,
  track/peer cleanup, deterministic glare-free negotiation.
- Free Google STUN servers are preconfigured; **TURN is optional** (see below).

### UI
- Modern dark music-social theme, responsive from mobile to desktop.
- Room layout: player + shared controls + queue, participants, chat with voice notes,
  and a voice-call strip.

---

## 🗂 Project structure

```
music together/
├─ .env                         # local keys (git-ignored)
├─ .env.example
├─ index.html
├─ vite.config.js               # base: './' for GitHub Pages
├─ tsconfig.json                # TS-ready (checkJs off)
├─ supabase/
│  ├─ schema.sql                # 001 baseline (run first)
│  ├─ migrations/
│  │  ├─ 002_security_hardening.sql
│  │  ├─ 003_advanced_features.sql
│  │  └─ 004_realtime_authorization.sql
│  └─ tests/
│     └─ security_rls_checks.sql
└─ src/
   ├─ main.jsx / App.jsx / index.css
   ├─ components/
   │  ├─ Lobby.jsx  RoomView.jsx  PlayerCard.jsx  QueuePanel.jsx
   │  ├─ ParticipantsPanel.jsx  ConnectionBadge.jsx  YouTubePlayer.jsx
   │  ├─ chat/ChatPanel.jsx
   │  ├─ voice/VoiceComposer.jsx  voice/VoiceNoteItem.jsx
   │  └─ call/VoiceCallPanel.jsx
   ├─ hooks/useAuth.js  useVoiceRecorder.js  useVoiceCall.js
   └─ lib/ api.js  supabase.js  playback.js  youtube.js  voiceNotes.js  call.js  emoji.js  errors.js
```

---

## 🚀 Setup

### 1. Install

```bash
npm install
```

### 2. Environment (`.env`)

```env
VITE_SUPABASE_URL=https://YOUR-REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...   # publishable/anon key (safe in browser)
VITE_YOUTUBE_API_KEY=AIza...                        # optional, for auto titles/thumbnails
```

Only `VITE_` variables are bundled. Never put the `sb_secret_…` / `service_role` key in a
Vite variable. The `NEXT_PUBLIC_*` duplicates are unused by this Vite app.

### 3. Apply the database migrations — in this order

Open the SQL Editor: `https://supabase.com/dashboard/project/zhhcgvoewrgrsgfyscgl/sql/new`

1. `supabase/schema.sql` — baseline tables, RLS, realtime publication.
2. `supabase/migrations/002_security_hardening.sql` — invite RPCs, RLS hardening, limits.
3. `supabase/migrations/003_advanced_features.sql` — playback versioning/modes, voice notes,
   private Storage bucket + policies.
4. `supabase/migrations/004_realtime_authorization.sql` — private call-channel authorization.

All files are idempotent. **The app detects the migration level** and shows a setup card if
`002–004` are missing. The live project currently has only `schema.sql` applied; the new
features and secure join require `002–004`.

### 4. Enable guest sign-in

Authentication → Providers → **Anonymous sign-ins → On**. Guests then only need a display name.
Email/OAuth can be added later without schema changes.

### 5. Run

```bash
npm run dev       # http://localhost:5173
npm run build     # production build -> dist/
npm run preview   # serve the build
```

---

## 🔐 Security model (summary of the audit remediation)

- **RLS enabled** on every table; chat/queue/voice reads require `is_room_member(room_id)`.
- **Invite codes are verified server-side** by `join_room_with_code`; direct membership
  inserts are revoked. Rooms have `is_private`; private rooms are invisible to non-members.
- **Host role is derived from `rooms.created_by`**; `room_members.role` is column- and
  trigger-locked against self-escalation.
- **Queue** inserts require membership + `added_by = auth.uid()`; direct `UPDATE` is revoked;
  identity columns are trigger-protected; track switches go through an atomic RPC.
- **Playback** writes go through `update_playback` / `set_now_playing`, which enforce host
  vs `everyone` mode and commit queue + room state atomically.
- **Soft deletes** (`deleted_at`, `left_at`) propagate removals through RLS-filtered UPDATE
  events — **do not enable `REPLICA IDENTITY FULL`** (Realtime DELETE events bypass RLS and
  full identity would leak deleted rows).
- **Abuse limits**: 50 members/room, 30 messages/60 s/user/room, 25 active queue items/user.
- **SECURITY DEFINER** functions all set `search_path = public`; RPC `EXECUTE` is revoked
  from `public`/`anon` and granted to `authenticated`.
- **Storage** bucket is private; object paths are `{room_id}/{note_id}.{ext}` and Storage RLS
  checks room membership on the first path segment.

### Rollback considerations

Migrations are **forward-only and additive**; they replace policies and revoke some grants.
The safest rollback is a **database backup / Point-in-Time Recovery taken before applying
`002`**. A manual downgrade must, in order: drop the policies created by `002/003/004`, drop
the RPCs/triggers/helper functions, drop the `voice_notes` table and Storage bucket policies,
then drop the added columns (`rooms.is_private`, `rooms.playback_*`, `rooms.controller_*`,
`rooms.last_event_id`, `room_members.left_at`, `queue_items.deleted_at`,
`messages.deleted_at`). Re-running the original `schema.sql` alone is **not** a clean
rollback: hardened policies use different names and permissive policies are OR-combined, so
leftover hardened policies/triggers would remain. Test any rollback on a staging project.

---

## 🌐 GitHub Pages

`vite.config.js` sets `base: './'`, so the `dist/` build works under a project path
(`https://<user>.github.io/<repo>/`). The app uses a query parameter (`?room=CODE`) and no
HTML5 routes, so no SPA 404 rewrite is required.

Because `.env` is not committed, provide the same `VITE_*` values as **GitHub Actions secrets**
when building in CI, then deploy `dist/`.

---

## 🧪 Testing

### Automated (run locally)

```bash
npm test         # Vitest: 52 tests (playback math, YouTube parsing, RPC wiring, migration consistency)
npm run typecheck
npm run build
```

The client security tests mock Supabase and assert that privileged operations call the
secured RPCs, identity fields come from the auth session, and soft-delete filters are used.
The migration test statically verifies RLS, RPCs, grants, `search_path`, and the absence of
`REPLICA IDENTITY FULL` / unrestricted policies.

### Database RLS tests (run on a throwaway test project)

`supabase/tests/security_rls_checks.sql` contains impersonation blocks for the six required
scenarios: unauthorized joining, private-room isolation, host escalation, queue tampering,
unauthorized playback, and cross-room access — with expected errors/row counts.

### Manual feature checklist (two browsers / devices)

1. Two members pause the same song → both pause.
2. One member seeks → all clients seek to the same position (drift correction).
3. Next track → everyone switches together.
4. Host-only mode: a member’s controls are disabled and RPC rejects changes.
5. Everyone mode: any member can play/pause/seek.
6. Unauthorized playback via direct API is rejected (`42501`).
7. Chat messages appear instantly in both windows; reload paginates history.
8. Record → preview → send voice note; it uploads and plays for the other member.
9. A voice note in Room A is inaccessible (API + Storage) from Room B.
10. Two+ participants join a call → each sees/hear the others.
11. Mute/unmute updates the roster and audio tracks.
12. Close a tab / drop network → peer and participant entries clean up; rejoin works.

---

## ⚙️ External configuration / optional services

- **Anonymous sign-ins** must be enabled (Auth → Providers).
- **Realtime → Settings → Allow public access**: leave **Enabled** for the current client
  (Postgres-Changes data channels are protected by table RLS; the call channel is private and
  uses `004` policies). If you disable public access (strict private-only), the room data
  channel must also be created with `{ config: { private: true } }` — the `004` SELECT policy
  already authorizes `room:` topics.
- **TURN (optional)**: the app ships free Google STUN. Calls work on typical home networks.
  For symmetric NAT / restrictive corporate networks, add a TURN server to `ICE_SERVERS` in
  `src/lib/call.js` (e.g. a self-hosted coturn or a provider you approve). No paid service is
  configured.
- **YouTube key**: restrict `VITE_YOUTUBE_API_KEY` in Google Cloud Console to the **YouTube
  Data API v3** and HTTP referrers (`http://localhost:5173/*`, your Pages domain). Playback
  itself uses the YouTube IFrame player and does not require the Data API key.
- **Storage**: the private bucket and its policies are created by `003`; no manual bucket
  creation is needed.

---

## ⚠️ Known limitations

- Voice calls are a **P2P mesh** — suitable for small rooms (~4–6 people). Larger rooms need
  an SFU (e.g. LiveKit/mediasoup) and TURN.
- Playback is state-synced (periodic drift correction), not frame-accurate; seek sync uses
  server timestamps.
- Anonymous identities are per-browser; clearing storage loses host ownership. Link email to
  recover.
- No CAPTCHA; abuse is mitigated by rate/cap triggers but should be monitored.
- Database/RLS tests were not executed against the live project (migrations await approval).
