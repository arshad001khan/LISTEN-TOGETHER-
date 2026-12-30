import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Static consistency checks between the baseline schema and the migrations.
// These do NOT execute SQL; they guard the artifacts until the migrations are
// applied to a real (test) Supabase project.
const root = process.cwd()
const read = (p) => readFileSync(join(root, p), 'utf8')

// Remove full-line SQL comments so prose warnings don't trip statement checks.
const stripComments = (sql) =>
  sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')

const schema = read('supabase/schema.sql')
const m002 = read('supabase/migrations/002_security_hardening.sql')
const m003 = read('supabase/migrations/003_advanced_features.sql')
const m004 = read('supabase/migrations/004_realtime_authorization.sql')
const code002 = stripComments(m002)
const code003 = stripComments(m003)
const code004 = stripComments(m004)

describe('baseline schema.sql', () => {
  for (const table of ['profiles', 'rooms', 'room_members', 'queue_items', 'messages']) {
    it(`enables RLS on public.${table}`, () => {
      expect(schema).toMatch(
        new RegExp(`alter table public\\.${table}\\s+enable row level security`, 'i'),
      )
    })
  }
})

describe('002 security hardening', () => {
  it('adds the required security RPCs', () => {
    for (const fn of [
      'create_room',
      'join_room_with_code',
      'leave_room',
      'remove_queue_item',
      'set_now_playing',
    ]) {
      expect(code002).toMatch(new RegExp(`function public\\.${fn}\\(`, 'i'))
    }
  })

  it('never enables REPLICA IDENTITY FULL', () => {
    expect(code002).not.toMatch(/replica identity\s+full/i)
  })

  it('creates no unrestricted USING(true) / WITH CHECK(true) policy', () => {
    expect(code002).not.toMatch(/using\s*\(\s*true\s*\)/i)
    expect(code002).not.toMatch(/with check\s*\(\s*true\s*\)/i)
  })

  it('revokes broad direct writes', () => {
    expect(code002).toMatch(/revoke insert, update on public\.rooms/i)
    expect(code002).toMatch(/revoke insert, update, delete on public\.room_members/i)
    expect(code002).toMatch(/revoke update on public\.queue_items/i)
  })

  it('locks membership role/identity with a trigger', () => {
    expect(code002).toMatch(/protect_room_members_identity/)
    expect(code002).toMatch(/new\.role is distinct from old\.role/)
  })

  it('protects queue identity columns', () => {
    expect(code002).toMatch(/protect_queue_identity/)
    expect(code002).toMatch(/new\.added_by is distinct from old\.added_by/)
  })

  it('sets a fixed search_path on every SECURITY DEFINER function', () => {
    const definerCount = (code002.match(/security definer/gi) || []).length
    const searchPathCount = (code002.match(/set search_path\s*=\s*public/gi) || []).length
    expect(searchPathCount).toBeGreaterThanOrEqual(definerCount)
  })

  it('restricts join RPC execute to authenticated', () => {
    expect(code002).toMatch(
      /grant\s+execute\s+on\s+function\s+public\.join_room_with_code[\s\S]*?to authenticated/i,
    )
    expect(code002).toMatch(
      /revoke\s+execute\s+on\s+function\s+public\.join_room_with_code[\s\S]*?from public, anon/i,
    )
  })

  it('adds abuse limits', () => {
    expect(code002).toMatch(/enforce_room_member_limit/)
    expect(code002).toMatch(/enforce_message_rate_limit/)
    expect(code002).toMatch(/enforce_queue_limit/)
  })
})

describe('003 advanced features', () => {
  it('adds versioned playback state and permission mode', () => {
    expect(code003).toMatch(/playback_version/)
    expect(code003).toMatch(/playback_mode/)
    expect(code003).toMatch(/controller_id/)
    expect(code003).toMatch(/function public\.update_playback\(/)
    expect(code003).toMatch(/function public\.set_playback_mode\(/)
  })

  it('makes track selection mode-aware', () => {
    expect(code003).toMatch(/v_room\.playback_mode = 'host'/)
  })

  it('creates voice_notes metadata with RLS and a private storage bucket', () => {
    expect(code003).toMatch(/create table if not exists public\.voice_notes/)
    expect(code003).toMatch(/room-voice-notes/)
    expect(code003).toMatch(/storage\.objects/)
    expect(code003).toMatch(/bucket_id = 'room-voice-notes'/)
  })

  it('never stores raw audio bytes in Postgres', () => {
    expect(code003).not.toMatch(/bytea/i)
  })

  it('does not use REPLICA IDENTITY FULL', () => {
    expect(code003).not.toMatch(/replica identity\s+full/i)
  })

  it('sets fixed search_path on its SECURITY DEFINER functions', () => {
    const definerCount = (code003.match(/security definer/gi) || []).length
    const searchPathCount = (code003.match(/set search_path\s*=\s*public/gi) || []).length
    expect(searchPathCount).toBeGreaterThanOrEqual(definerCount)
  })
})

describe('004 realtime authorization', () => {
  it('adds membership-scoped policies on realtime.messages', () => {
    expect(code004).toMatch(/realtime\.messages/)
    expect(code004).toMatch(/realtime\.topic\(\)/)
    expect(code004).toMatch(/is_room_member/)
    expect(code004).toMatch(/extension in \('broadcast', 'presence'\)/)
  })

  it('does not try to re-enable RLS on realtime.messages', () => {
    expect(code004).not.toMatch(/alter table realtime\.messages enable row level security/i)
  })
})
