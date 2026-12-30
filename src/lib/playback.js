// Pure playback-synchronization helpers (no React / Supabase imports).

export const DRIFT_SOFT_SECONDS = 2.5
export const DRIFT_HARD_SECONDS = 6
export const SYNC_TICK_MS = 1000
export const MAX_SEEK = 24 * 60 * 60 // sanity clamp: 24h

// Authoritative position derived from the server timestamp.
// The server stores position_seconds at playback_updated_at; while playing it
// advances by elapsed real time. All clients run the same math.
export function expectedPosition(room, nowMs = Date.now()) {
  if (!room) return 0
  const base = Number(room.position_seconds)
  const start = Number.isFinite(base) ? base : 0

  if (!room.is_playing || !room.playback_updated_at) return clamp(start, 0, MAX_SEEK)

  const updated = Date.parse(room.playback_updated_at)
  if (Number.isNaN(updated)) return clamp(start, 0, MAX_SEEK)

  const elapsed = Math.max(0, (nowMs - updated) / 1000)
  return clamp(start + elapsed, 0, MAX_SEEK)
}

// playerTime - expected. Positive means this client is ahead.
export function driftSeconds(playerTime, expected) {
  if (!Number.isFinite(playerTime)) return 0
  return playerTime - expected
}

export function clamp(value, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, n))
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

export function createEventId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  // Fallback for older browsers.
  return 'evt-' + Math.random().toString(36).slice(2) + Date.now().toString(36)
}

// Compare two room states and decide whether a remote version should be applied.
// Returns true when the incoming state is newer (or the first state).
export function isNewerState(incoming, lastAppliedVersion, lastEventId) {
  if (!incoming) return false
  const version = Number(incoming.playback_version ?? 0)
  if (lastEventId && incoming.last_event_id && incoming.last_event_id === lastEventId) {
    return false
  }
  return version >= Number(lastAppliedVersion ?? 0)
}
