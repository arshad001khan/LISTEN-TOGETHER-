import { useEffect, useRef } from 'react'

function RemoteAudio({ stream }) {
  const audioRef = useRef(null)
  useEffect(() => {
    const audio = audioRef.current
    if (audio && stream) {
      audio.srcObject = stream
      // Explicit play() in addition to autoPlay for WebRTC MediaStreams.
      audio.play().catch(() => {})
    }
    return () => {
      if (audio) audio.srcObject = null
    }
  }, [stream])
  return <audio ref={audioRef} autoPlay playsInline />
}

export default function VoiceCallPanel({ call, currentUserId }) {
  const {
    status,
    isRequesting,
    isConnected,
    muted,
    participants,
    remoteStreams,
    speakingId,
    error,
    join,
    leave,
    toggleMute,
  } = call

  return (
    <section className={`card call-card ${isConnected ? 'call-active' : ''}`}>
      <div className="call-main">
        <div className="call-title">
          <span className="call-icon" aria-hidden="true">📞</span>
          <strong>Voice call</strong>
          {isConnected && <span className="call-count">{participants.length} in call</span>}
        </div>

        {!isConnected ? (
          <button type="button" className="btn btn-primary btn-small" onClick={join} disabled={isRequesting}>
            {isRequesting ? (
              <>
                <span className="spinner" /> Joining…
              </>
            ) : (
              'Join voice call'
            )}
          </button>
        ) : (
          <div className="call-actions">
            <button
              type="button"
              className={`btn btn-small ${muted ? 'btn-danger-solid' : ''}`}
              onClick={toggleMute}
            >
              {muted ? '🔇 Unmute' : '🎤 Mute'}
            </button>
            <button type="button" className="btn btn-small btn-danger-ghost" onClick={leave}>
              Leave
            </button>
          </div>
        )}
      </div>

      {error && <p className="inline-error call-error" role="alert">{error}</p>}

      {isConnected && (
        <>
          <div className="call-participants">
            {participants.map((p) => (
              <div
                key={p.id}
                className={`call-chip ${speakingId === p.id ? 'speaking' : ''} ${p.id === currentUserId ? 'self' : ''}`}
              >
                <span className="call-avatar" aria-hidden="true">
                  {(p.name || '?').charAt(0).toUpperCase()}
                </span>
                <span className="call-name">{p.name}</span>
                {p.id === currentUserId && <span className="you-badge">you</span>}
                {p.muted && <span className="call-muted" title="Muted">🔇</span>}
                {speakingId === p.id && <span className="call-wave" aria-hidden="true" />}
              </div>
            ))}
          </div>

          <div className="call-audio" aria-hidden="true">
            {Object.entries(remoteStreams).map(([peerId, stream]) => (
              <RemoteAudio key={peerId} stream={stream} />
            ))}
          </div>

          <p className="call-hint">
            Peer-to-peer audio (WebRTC) · best for small rooms. On restrictive networks a TURN server may be
            required — see README.
          </p>
        </>
      )}
    </section>
  )
}
