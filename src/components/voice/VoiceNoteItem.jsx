import { useEffect, useRef, useState } from 'react'
import { fetchVoiceNoteUrl } from '../../lib/voiceNotes'
import { formatClock } from '../../lib/playback'

function pseudoPeaks(seed) {
  let hash = 0
  for (let i = 0; i < String(seed).length; i += 1) {
    hash = (hash * 31 + String(seed).charCodeAt(i)) >>> 0
  }
  return Array.from({ length: 30 }, (_, i) => {
    const x = Math.sin(hash + i * 12.9898) * 43758.5453
    return 0.18 + (x - Math.floor(x)) * 0.82
  })
}

export default function VoiceNoteItem({ note, isOwn, canDelete, onDelete }) {
  const [loading, setLoading] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState(null)
  const audioRef = useRef(null)
  const urlRef = useRef(null)

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current = null
      }
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    }
  }, [])

  async function ensureAudio() {
    if (audioRef.current) return audioRef.current
    setLoading(true)
    setError(null)
    try {
      if (!urlRef.current) urlRef.current = await fetchVoiceNoteUrl(note.storage_path)
      const audio = new Audio(urlRef.current)
      audioRef.current = audio
      audio.onended = () => {
        setPlaying(false)
        setProgress(0)
      }
      audio.ontimeupdate = () => {
        const total = audio.duration || Number(note.duration_seconds) || 1
        setProgress(Math.min(1, audio.currentTime / total))
      }
      audio.onerror = () => setError('Playback failed')
      return audio
    } catch {
      setError('Could not load this voice note')
      return null
    } finally {
      setLoading(false)
    }
  }

  async function toggle() {
    if (playing && audioRef.current) {
      audioRef.current.pause()
      setPlaying(false)
      return
    }
    const audio = await ensureAudio()
    if (!audio) return
    try {
      await audio.play()
      setPlaying(true)
    } catch {
      setError('Tap play again to allow audio playback')
    }
  }

  const peaks =
    Array.isArray(note.waveform) && note.waveform.length >= 5
      ? note.waveform.slice(0, 48).map((n) => Math.max(0.1, Math.min(1, Number(n) || 0.2)))
      : pseudoPeaks(note.id)

  return (
    <div className={`voice-note ${isOwn ? 'voice-note-own' : ''}`}>
      <button
        type="button"
        className="voice-play"
        onClick={toggle}
        disabled={loading}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
      >
        {loading ? '…' : playing ? '⏸' : '▶'}
      </button>
      <div className="voice-body">
        <div className="voice-wave" aria-hidden="true">
          {peaks.map((level, i) => (
            <span
              key={i}
              className={i / peaks.length <= progress ? 'wave-played' : ''}
              style={{ height: `${5 + level * 22}px` }}
            />
          ))}
        </div>
        <div className="voice-meta">
          <span className="voice-sender">{note.sender_name}</span>
          <span className="voice-duration">{formatClock(note.duration_seconds)}</span>
        </div>
        {error && <span className="voice-error">{error}</span>}
      </div>
      {canDelete && (
        <button
          type="button"
          className="voice-delete"
          onClick={() => onDelete?.(note)}
          title="Delete voice note"
          aria-label="Delete voice note"
        >
          🗑
        </button>
      )}
    </div>
  )
}
