import { useCallback, useEffect, useState } from 'react'
import Lobby from './components/Lobby.jsx'
import RoomView from './components/RoomView.jsx'
import ConnectionBadge from './components/ConnectionBadge.jsx'
import { useAuth } from './hooks/useAuth.js'
import { checkConnection } from './lib/api.js'

const NAME_STORAGE_KEY = 'music-together:display-name'

function readInitialName() {
  try {
    return localStorage.getItem(NAME_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

function readInitialRoomCode() {
  try {
    return new URLSearchParams(window.location.search).get('room') || ''
  } catch {
    return ''
  }
}

export default function App() {
  const [displayName, setDisplayName] = useState(readInitialName)
  const auth = useAuth()

  const [conn, setConn] = useState(null) // null = first check in progress
  const [checking, setChecking] = useState(true)
  const [activeRoom, setActiveRoom] = useState(null)
  const [initialCode, setInitialCode] = useState(readInitialRoomCode)

  // Persist the chosen display name.
  useEffect(() => {
    try {
      localStorage.setItem(NAME_STORAGE_KEY, displayName)
    } catch {
      /* private mode etc. */
    }
  }, [displayName])

  const recheck = useCallback(async () => {
    setChecking(true)
    const result = await checkConnection()
    setConn(result)
    setChecking(false)
    return result
  }, [])

  useEffect(() => {
    recheck()
  }, [recheck])

  // Silently establish an anonymous guest session (best effort; the lobby
  // explains what to do if the provider is disabled).
  useEffect(() => {
    auth.ensureGuest(displayName || 'Guest').catch(() => {
      /* error is stored in auth.authError and shown in the lobby */
    })
    // Run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const writeRoomParam = useCallback((code) => {
    try {
      const url = new URL(window.location.href)
      if (code) url.searchParams.set('room', code)
      else url.searchParams.delete('room')
      window.history.replaceState({}, '', url)
    } catch {
      /* non-critical */
    }
  }, [])

  const handleEnterRoom = useCallback(
    (room) => {
      setActiveRoom(room)
      writeRoomParam(room.code)
    },
    [writeRoomParam],
  )

  const handleLeave = useCallback(() => {
    setActiveRoom(null)
    writeRoomParam(null)
  }, [writeRoomParam])

  const handleAutoJoinHandled = useCallback(() => {
    setInitialCode('')
    writeRoomParam(null)
  }, [writeRoomParam])

  return (
    <div className="app-shell">
      <header className="app-header">
        <a
          className="brand"
          href="/"
          onClick={(event) => {
            event.preventDefault()
            handleLeave()
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            ♫
          </span>
          <span className="brand-name">Music Together</span>
        </a>

        <div className="header-right">
          {activeRoom && (
            <button type="button" className="btn btn-small btn-ghost" onClick={handleLeave}>
              ← Lobby
            </button>
          )}
          <ConnectionBadge conn={conn} onRetry={recheck} />
        </div>
      </header>

      <main className="app-main">
        {activeRoom ? (
          <RoomView
            room={activeRoom}
            displayName={displayName.trim() || 'Guest'}
            userId={auth.userId}
            ensureGuest={auth.ensureGuest}
            onLeave={handleLeave}
          />
        ) : (
          <Lobby
            displayName={displayName}
            onDisplayNameChange={setDisplayName}
            session={auth.session}
            authReady={auth.authReady}
            authError={auth.authError}
            ensureGuest={auth.ensureGuest}
            conn={conn}
            checking={checking}
            onRecheck={recheck}
            onEnterRoom={handleEnterRoom}
            initialCode={initialCode}
            onAutoJoinHandled={handleAutoJoinHandled}
          />
        )}
      </main>
    </div>
  )
}
