import { useEffect, useState } from 'react'
import { useVoiceRecorder } from '../../hooks/useVoiceRecorder'
import { formatClock } from '../../lib/playback'

export default function VoiceComposer({ onSend, uploading = false, disabled = false }) {
  const recorder = useVoiceRecorder()
  const [previewUrl, setPreviewUrl] = useState(null)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    if (recorder.result?.blob) {
      const url = URL.createObjectURL(recorder.result.blob)
      setPreviewUrl(url)
      return () => URL.revokeObjectURL(url)
    }
    setPreviewUrl(null)
    return undefined
  }, [recorder.result])

  if (!recorder.supported) {
    return <p className="muted voice-unsupported">Voice notes need a browser with MediaRecorder support.</p>
  }

  async function handleSend() {
    if (!recorder.result) return
    setSending(true)
    try {
      await onSend?.(recorder.result)
      recorder.clearResult()
    } catch {
      /* The parent surfaces the error; keep the preview so the user can retry. */
    } finally {
      setSending(false)
    }
  }

  if (recorder.result && previewUrl) {
    return (
      <div className="voice-preview">
        <audio src={previewUrl} controls className="voice-preview-audio" />
        <div className="voice-preview-actions">
          <button type="button" className="btn btn-small" onClick={recorder.clearResult} disabled={sending || uploading}>
            Discard
          </button>
          <button type="button" className="btn btn-small btn-primary" onClick={handleSend} disabled={sending || uploading}>
            {sending || uploading ? (
              <>
                <span className="spinner" /> Uploading…
              </>
            ) : (
              'Send voice note'
            )}
          </button>
        </div>
      </div>
    )
  }

  if (recorder.isRecording) {
    return (
      <div className="voice-recording" role="status" aria-live="polite">
        <button type="button" className="voice-stop" onClick={recorder.stop} aria-label="Stop recording">
          ■
        </button>
        <span className="voice-timer">
          {formatClock(recorder.elapsed)} / {formatClock(recorder.maxSeconds)}
        </span>
        <span className="voice-live-bars" aria-hidden="true">
          {recorder.levels.map((level, i) => (
            <span key={i} style={{ height: `${4 + level * 26}px` }} />
          ))}
        </span>
        <button type="button" className="btn btn-small btn-ghost" onClick={recorder.cancel}>
          Cancel
        </button>
      </div>
    )
  }

  return (
    <div className="voice-composer">
      <button
        type="button"
        className="voice-record-btn"
        onClick={() => recorder.start()}
        disabled={disabled}
        title="Record a voice note (up to 2 minutes)"
      >
        🎤 <span>Voice note</span>
      </button>
      {recorder.error && (
        <span className="voice-error" role="alert">
          {recorder.error}
        </span>
      )}
    </div>
  )
}
