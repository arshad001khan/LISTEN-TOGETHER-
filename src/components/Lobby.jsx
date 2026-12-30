import { useEffect, useRef, useState } from 'react'
import { createRoom, joinRoomWithCode, listRooms } from '../lib/api'
import { humanizeError } from '../lib/errors'
import { DASHBOARD_AUTH_PROVIDERS_URL, DASHBOARD_SQL_URL } from '../lib/supabase'

function formatWhen(iso) {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return ''
  }
}

export default function Lobby({
  displayName,
  onDisplayNameChange,
  session,
  authReady,
  authError,
  ensureGuest,
  conn,
  checking,
  onRecheck,
  onEnterRoom,
  initialCode,
  onAutoJoinHandled,
}) {
  const [roomName, setRoomName] = useState('')
  const [description, setDescription] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const [joinCode, setJoinCode] = useState(initialCode || '')
  const [rooms, setRooms] = useState([])
  const [loadingRooms, setLoadingRooms] = useState(false)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)
  const autoTriedRef = useRef(false)

  const schemaReady = Boolean(conn?.connected && conn?.schema)
  const signedIn = Boolean(session?.user?.id)

  async function refreshRooms() {
    if (!schemaReady) return
    setLoadingRooms(true)
    try {
      setRooms(await listRooms())
    } catch {
      /* lobby list is non-critical */
    } finally {
      setLoadingRooms(false)
    }
  }

  useEffect(() => {
    refreshRooms()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaReady, session?.user?.id])

  // Poll the lobby list instead of a global realtime channel (works under
  // both public and private Realtime project settings).
  useEffect(() => {
    if (!schemaReady) return undefined
    const interval = setInterval(refreshRooms, 12000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshRooms()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaReady, signedIn])

  async function handleCreate(event) {
    event.preventDefault()
    setError(null)

    if (!displayName.trim()) {
      setError('Pick a display name first so your friends can see who is in the room.')
      return
    }
    if (!roomName.trim()) {
      setError('Give your room a name.')
      return
    }

    setBusy('create')
    try {
      await ensureGuest(displayName)
      const room = await createRoom({ name: roomName, description, displayName, isPrivate })
      onEnterRoom(room)
    } catch (err) {
      setError(humanizeError(err))
    } finally {
      setBusy(null)
    }
  }

  async function joinByCode(codeOverride) {
    const code = String(codeOverride ?? joinCode).trim().toUpperCase()
    setError(null)

    if (!displayName.trim()) {
      setError('Pick a display name first so your friends can see who joined.')
      return false
    }
    if (code.replace(/\s/g, '').length < 4) {
      setError('Enter the 6-character room code (for example K7P2QX).')
      return false
    }

    setBusy(codeOverride ? 'auto' : 'join')
    try {
      await ensureGuest(displayName)
      // The RPC validates the code AND creates the membership atomically.
      const room = await joinRoomWithCode(code, displayName)
      onEnterRoom(room)
      return true
    } catch (err) {
      setError(humanizeError(err))
      return false
    } finally {
      setBusy(null)
    }
  }

  function handleJoinSubmit(event) {
    event.preventDefault()
    joinByCode()
  }

  // Invite-link auto join.
  useEffect(() => {
    if (!initialCode || autoTriedRef.current || !authReady) return undefined
    autoTriedRef.current = true
    onAutoJoinHandled?.()
    joinByCode(initialCode)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode, authReady])

  const showSchemaCard = conn && conn.connected && !conn.schema
  const showMigrationsCard = conn && conn.connected && conn.schema && conn.hardened === false
  const showOfflineCard = conn && !conn.connected
  const showAuthWarning = authError && /anonymous/i.test(authError.message || '')

  return (
    <div className="lobby">
      <section className="hero">
        <p className="hero-eyebrow">Supabase · Realtime · WebRTC · YouTube</p>
        <h1>Music Together</h1>
        <p className="hero-sub">
          Create a shared room, queue YouTube videos, sync playback, send voice notes and talk
          over peer-to-peer voice — with live chat and everyone&apos;s requests in one place.
        </p>
      </section>

      {checking && (
        <div className="notice notice-info">
          <span className="spinner" aria-hidden="true" /> Checking your Supabase connection…
        </div>
      )}

      {showOfflineCard && (
        <div className="notice notice-error">
          <strong>Can&apos;t reach Supabase.</strong>
          <span>{conn.detail || 'Check the URL and keys in your .env file, and your network.'}</span>
          <button type="button" className="btn btn-ghost" onClick={onRecheck}>Try again</button>
        </div>
      )}

      {showSchemaCard && (
        <div className="notice notice-warn setup-card">
          <strong>Database setup required: apply the SQL migrations.</strong>
          <ol className="setup-steps">
            <li>
              Open the Supabase SQL Editor and run <code>supabase/schema.sql</code>, then{' '}
              <code>supabase/migrations/002_security_hardening.sql</code> and{' '}
              <code>supabase/migrations/003_advanced_features.sql</code> in order.
              <a className="btn btn-small" href={DASHBOARD_SQL_URL} target="_blank" rel="noreferrer">
                Open SQL Editor ↗
              </a>
            </li>
            <li>
              Enable <b>Anonymous sign-ins</b> under Authentication → Providers so guests can join
              with just a display name.
              <a className="btn btn-small" href={DASHBOARD_AUTH_PROVIDERS_URL} target="_blank" rel="noreferrer">
                Open Auth Providers ↗
              </a>
            </li>
            <li>
              Then re-check the connection.
              <button type="button" className="btn btn-small btn-primary" onClick={onRecheck}>
                Re-check
              </button>
            </li>
          </ol>
          {conn.detail && <p className="setup-detail">Server message: {conn.detail}</p>}
        </div>
      )}

      {showMigrationsCard && (
        <div className="notice notice-warn setup-card">
          <strong>Security &amp; advanced-feature migrations are not applied yet.</strong>
          <span>
            The base tables exist, but the invite-code RPCs, RLS hardening, versioned playback,
            voice-note storage and call authorization live in the numbered migrations. Until they
            run, creating/joining rooms and the new features will return errors.
          </span>
          <ol className="setup-steps">
            <li>
              Run <code>supabase/migrations/002_security_hardening.sql</code> in the SQL Editor.
            </li>
            <li>
              Then run <code>supabase/migrations/003_advanced_features.sql</code>.
            </li>
            <li>
              Then run <code>supabase/migrations/004_realtime_authorization.sql</code> for voice-call
              signaling.
            </li>
            <li>
              Confirm Anonymous sign-ins are enabled, then re-check.
              <button type="button" className="btn btn-small btn-primary" onClick={onRecheck}>
                Re-check
              </button>
            </li>
          </ol>
          <a className="btn btn-small" href={DASHBOARD_SQL_URL} target="_blank" rel="noreferrer">
            Open SQL Editor ↗
          </a>
        </div>
      )}

      {showAuthWarning && !showSchemaCard && (
        <div className="notice notice-warn">
          <strong>Guest sign-in isn&apos;t enabled yet.</strong>
          <span>
            Enable “Anonymous sign-ins” in Supabase, then retry.{' '}
            <a href={DASHBOARD_AUTH_PROVIDERS_URL} target="_blank" rel="noreferrer">Open settings ↗</a>
          </span>
        </div>
      )}

      {error && (
        <div className="notice notice-error" role="alert">
          {error}
          <button type="button" className="notice-close" onClick={() => setError(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      <section className="card name-card">
        <label className="field">
          <span className="field-label">Your display name</span>
          <input
            className="input"
            value={displayName}
            maxLength={40}
            placeholder="e.g. Alex"
            onChange={(e) => onDisplayNameChange(e.target.value)}
          />
        </label>
        <span className="name-hint">Stored only in this browser and sent with your messages/requests.</span>
      </section>

      <div className="lobby-grid">
        <form className="card form-card" onSubmit={handleCreate}>
          <h2>Create a room</h2>
          <label className="field">
            <span className="field-label">Room name</span>
            <input
              className="input"
              value={roomName}
              maxLength={80}
              placeholder="Friday night listening party"
              onChange={(e) => setRoomName(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">
              Description <span className="field-optional">(optional)</span>
            </span>
            <input
              className="input"
              value={description}
              maxLength={300}
              placeholder="What are we listening to?"
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="field field-checkbox">
            <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} />
            <span>
              Private room <span className="field-optional">(hidden from the lobby; invite code only)</span>
            </span>
          </label>
          <button className="btn btn-primary btn-block" type="submit" disabled={busy !== null}>
            {busy === 'create' ? <><span className="spinner" /> Creating…</> : 'Create room'}
          </button>
        </form>

        <form className="card form-card" onSubmit={handleJoinSubmit}>
          <h2>Join with a code</h2>
          <label className="field">
            <span className="field-label">Room code or invite link</span>
            <input
              className="input input-code"
              value={joinCode}
              maxLength={200}
              placeholder="K7P2QX or https://…?room=K7P2QX"
              onChange={(e) => {
                const value = e.target.value
                const match = value.match(/[?&]room=([A-Za-z0-9]{4,12})/)
                setJoinCode(match ? match[1].toUpperCase() : value.toUpperCase())
              }}
            />
          </label>
          <button className="btn btn-block" type="submit" disabled={busy !== null}>
            {busy === 'join' || busy === 'auto' ? <><span className="spinner" /> Joining…</> : 'Join room'}
          </button>
          <p className="form-hint">Codes are 6 characters, e.g. K7P2QX.</p>
        </form>
      </div>

      <section className="card rooms-card">
        <div className="rooms-head">
          <h2>Open rooms</h2>
          <button type="button" className="btn btn-small btn-ghost" onClick={refreshRooms} disabled={!schemaReady}>
            {loadingRooms ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {!schemaReady ? (
          <p className="muted">Run the database migrations above to see live rooms.</p>
        ) : loadingRooms && rooms.length === 0 ? (
          <p className="muted">Loading rooms…</p>
        ) : rooms.length === 0 ? (
          <p className="muted">No open rooms yet — be the first to create one.</p>
        ) : (
          <ul className="room-list">
            {rooms.map((room) => (
              <li key={room.id} className="room-list-item">
                <div className="room-list-main">
                  <span className="room-list-name">
                    {room.is_private && <span className="private-lock" title="Private room">🔒</span>}
                    {room.name}
                  </span>
                  <span className="room-list-meta">
                    <code className="code-chip">{room.code}</code>
                    <span>· {formatWhen(room.created_at)}</span>
                    {room.current_video_title && (
                      <span className="room-list-now">♪ {room.current_video_title}</span>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-small btn-primary"
                  disabled={busy !== null}
                  onClick={() => {
                    setJoinCode(room.code)
                    joinByCode(room.code)
                  }}
                >
                  Join
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="lobby-footer">
        <a href={DASHBOARD_SQL_URL} target="_blank" rel="noreferrer">SQL Editor</a>
        <span>·</span>
        <a href={DASHBOARD_AUTH_PROVIDERS_URL} target="_blank" rel="noreferrer">Auth Providers</a>
        <span>·</span>
        <span>Keys live in your local .env and are protected by RLS.</span>
      </footer>
    </div>
  )
}
