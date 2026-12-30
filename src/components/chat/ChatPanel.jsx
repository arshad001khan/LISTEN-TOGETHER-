import { useEffect, useMemo, useRef, useState } from 'react'
import { EMOJIS } from '../../lib/emoji'
import { createEventId } from '../../lib/playback'
import VoiceComposer from '../voice/VoiceComposer.jsx'
import VoiceNoteItem from '../voice/VoiceNoteItem.jsx'

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function avatarColor(name = '?') {
  let hash = 0
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  const hues = [258, 320, 190, 152, 24, 210, 280, 0]
  return `hsl(${hues[hash % hues.length]} 70% 55%)`
}

function Avatar({ name }) {
  return (
    <span className="chat-avatar" style={{ background: avatarColor(name) }} aria-hidden="true">
      {(name || '?').trim().charAt(0).toUpperCase()}
    </span>
  )
}

export default function ChatPanel({
  messages = [],
  voiceNotes = [],
  currentUserId,
  displayName,
  isHost = false,
  hasMore = false,
  loadingOlder = false,
  onLoadOlder,
  onSendMessage,
  onSendVoice,
  onDeleteVoice,
  voiceUploading = false,
}) {
  const [draft, setDraft] = useState('')
  const [showEmoji, setShowEmoji] = useState(false)
  const [pending, setPending] = useState([])
  const [sending, setSending] = useState(false)
  const scrollRef = useRef(null)
  const stickRef = useRef(true)

  const items = useMemo(() => {
    const textItems = messages.map((m) => ({ kind: 'text', key: m.id, at: Date.parse(m.created_at) || 0, data: m }))
    const voiceItems = voiceNotes.map((v) => ({ kind: 'voice', key: v.id, at: Date.parse(v.created_at) || 0, data: v }))
    const pendingItems = pending.map((p) => ({ kind: 'text', key: p.id, at: Date.parse(p.created_at) || Date.now(), data: p, pending: true }))
    return [...textItems, ...voiceItems, ...pendingItems].sort((a, b) => a.at - b.at)
  }, [messages, voiceNotes, pending])

  useEffect(() => {
    const el = scrollRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [items.length])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140
  }

  async function sendText(content) {
    const text = content.trim().slice(0, 500)
    if (!text || sending) return
    setSending(true)
    const tempId = `temp-${createEventId()}`
    setPending((prev) => [
      ...prev,
      {
        id: tempId,
        content: text,
        display_name: displayName || 'Guest',
        user_id: currentUserId,
        created_at: new Date().toISOString(),
        status: 'sending',
      },
    ])
    setDraft('')
    setShowEmoji(false)
    try {
      await onSendMessage?.(text)
      setPending((prev) => prev.filter((m) => m.id !== tempId))
    } catch (err) {
      setPending((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, status: 'failed', error: err?.message } : m)),
      )
    } finally {
      setSending(false)
    }
  }

  async function retry(message) {
    setPending((prev) => prev.map((m) => (m.id === message.id ? { ...m, status: 'sending' } : m)))
    try {
      await onSendMessage?.(message.content)
      setPending((prev) => prev.filter((m) => m.id !== message.id))
    } catch (err) {
      setPending((prev) =>
        prev.map((m) => (m.id === message.id ? { ...m, status: 'failed', error: err?.message } : m)),
      )
    }
  }

  function handleSubmit(event) {
    event.preventDefault()
    sendText(draft)
  }

  return (
    <section className="card chat-card">
      <div className="chat-header">
        <h2>Room chat</h2>
        <button
          type="button"
          className="btn btn-small btn-ghost"
          onClick={onLoadOlder}
          disabled={!hasMore || loadingOlder}
        >
          {loadingOlder ? 'Loading…' : hasMore ? 'Load earlier' : 'Latest'}
        </button>
      </div>

      <div className="chat-messages" ref={scrollRef} onScroll={handleScroll}>
        {loadingOlder && <p className="muted chat-loading">Loading earlier messages…</p>}
        {items.length === 0 ? (
          <p className="muted chat-empty">No messages yet — say hello 👋</p>
        ) : (
          items.map((item) => {
            if (item.kind === 'voice') {
              const note = item.data
              const isOwn = note.sender_id === currentUserId
              return (
                <div key={item.key} className={`chat-row ${isOwn ? 'chat-row-own' : ''}`}>
                  {!isOwn && <Avatar name={note.sender_name} />}
                  <VoiceNoteItem
                    note={note}
                    isOwn={isOwn}
                    canDelete={isOwn || isHost}
                    onDelete={onDeleteVoice}
                  />
                </div>
              )
            }

            const message = item.data
            const isOwn = message.user_id === currentUserId
            const status = item.pending ? message.status : null
            return (
              <div key={item.key} className={`chat-row ${isOwn ? 'chat-row-own' : ''}`}>
                {!isOwn && <Avatar name={message.display_name} />}
                <div className={`chat-message ${isOwn ? 'chat-message-own' : ''} ${status === 'failed' ? 'chat-message-failed' : ''}`}>
                  <div className="chat-message-head">
                    <span className="chat-author">{message.display_name}</span>
                    <span className="chat-time">{formatTime(message.created_at)}</span>
                  </div>
                  <div className="chat-content">{message.content}</div>
                  {status === 'sending' && <span className="msg-status">Sending…</span>}
                  {status === 'failed' && (
                    <button type="button" className="msg-status msg-retry" onClick={() => retry(message)}>
                      Failed to send · tap to retry
                    </button>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>

      <VoiceComposer onSend={onSendVoice} uploading={voiceUploading} />

      <form className="chat-form" onSubmit={handleSubmit}>
        <div className="chat-input-wrap">
          <button
            type="button"
            className={`emoji-toggle ${showEmoji ? 'active' : ''}`}
            onClick={() => setShowEmoji((v) => !v)}
            aria-label="Toggle emoji"
          >
            🙂
          </button>
          {showEmoji && (
            <div className="emoji-popover" role="listbox" aria-label="Emoji">
              {EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="emoji-item"
                  onClick={() => {
                    setDraft((d) => d + emoji)
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          <input
            className="input chat-input"
            value={draft}
            maxLength={500}
            placeholder="Message the room…"
            aria-label="Chat message"
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <button className="btn btn-primary" type="submit" disabled={sending || !draft.trim()}>
          Send
        </button>
      </form>
    </section>
  )
}
