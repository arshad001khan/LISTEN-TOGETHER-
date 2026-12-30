import { useState } from 'react'
import { fetchVideoMeta, parseYouTubeId, youtubeThumbnail } from '../lib/youtube'
import { humanizeError } from '../lib/errors'

export default function QueuePanel({ queue, canControl, isHost, currentUserId, currentVideoId, onPlay, onRemove, onAddSong }) {
  const [songInput, setSongInput] = useState('')
  const [songTitle, setSongTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState(null)

  async function handleSubmit(event) {
    event.preventDefault()
    setError(null)

    const videoId = parseYouTubeId(songInput)
    if (!videoId) {
      setError('Paste a valid YouTube link (watch, youtu.be, Shorts) or an 11-character video ID.')
      return
    }

    setBusy(true)
    try {
      let meta = null
      if (!songTitle.trim()) {
        setResolving(true)
        meta = await fetchVideoMeta(videoId)
        setResolving(false)
      }

      await onAddSong?.({
        videoId,
        title: songTitle.trim() || meta?.title || `YouTube video ${videoId}`,
        channelTitle: meta?.channelTitle || null,
        thumbnail: meta?.thumbnail || youtubeThumbnail(videoId),
      })

      setSongInput('')
      setSongTitle('')
    } catch (err) {
      setError(humanizeError(err))
    } finally {
      setBusy(false)
      setResolving(false)
    }
  }

  const queuedCount = queue.filter((q) => q.status === 'queued').length

  return (
    <section className="card queue-card">
      <div className="section-head">
        <h2>Up next</h2>
        <span className="muted">{queuedCount} queued</span>
      </div>

      <form className="add-song-form" onSubmit={handleSubmit}>
        <input
          className="input"
          value={songInput}
          placeholder="Paste a YouTube link…"
          aria-label="YouTube link"
          onChange={(e) => setSongInput(e.target.value)}
        />
        <input
          className="input"
          value={songTitle}
          placeholder="Title (optional — auto-detected)"
          aria-label="Optional title"
          onChange={(e) => setSongTitle(e.target.value)}
        />
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy || resolving ? (
            <>
              <span className="spinner" /> {resolving ? 'Looking up…' : 'Adding…'}
            </>
          ) : (
            '+ Add'
          )}
        </button>
      </form>

      {error && <p className="inline-error" role="alert">{error}</p>}

      {queue.length === 0 ? (
        <p className="muted queue-empty">The queue is empty. Add the first track above.</p>
      ) : (
        <ul className="queue-list">
          {queue.map((item) => {
            const isCurrent = item.video_id === currentVideoId && item.status === 'playing'
            const canRemove = isHost || item.added_by === currentUserId
            return (
              <li key={item.id} className={`queue-item queue-${item.status} ${isCurrent ? 'is-current' : ''}`}>
                {item.thumbnail_url ? (
                  <img className="queue-thumb" src={item.thumbnail_url} alt="" loading="lazy" />
                ) : (
                  <span className="queue-thumb queue-thumb-fallback">♪</span>
                )}
                <div className="queue-item-main">
                  <span className="queue-item-title" title={item.title}>{item.title}</span>
                  <span className="queue-item-sub">
                    {item.channel_title ? `${item.channel_title} · ` : ''}
                    {item.added_by_name}
                  </span>
                </div>
                <span className={`status-pill status-${item.status}`}>{item.status}</span>
                {item.status !== 'playing' && (
                  <button
                    type="button"
                    className="btn btn-small btn-primary"
                    onClick={() => onPlay?.(item)}
                    disabled={!canControl}
                    title={canControl ? 'Play this now for everyone' : 'Only the host can start playback'}
                  >
                    ▶
                  </button>
                )}
                {canRemove && (
                  <button
                    type="button"
                    className="btn btn-small btn-danger-ghost"
                    onClick={() => onRemove?.(item)}
                    title="Remove from queue"
                    aria-label={`Remove ${item.title}`}
                  >
                    ✕
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
