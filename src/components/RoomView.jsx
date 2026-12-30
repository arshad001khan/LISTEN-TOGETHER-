import { useCallback, useEffect, useRef, useState } from 'react'
import PlayerCard from './PlayerCard.jsx'
import QueuePanel from './QueuePanel.jsx'
import ParticipantsPanel from './ParticipantsPanel.jsx'
import ChatPanel from './chat/ChatPanel.jsx'
import VoiceCallPanel from './call/VoiceCallPanel.jsx'
import { useVoiceCall } from '../hooks/useVoiceCall.js'
import {
  addQueueItem,
  createVoiceNote,
  deleteVoiceNote as deleteVoiceNoteRecord,
  getRoomById,
  joinRoomWithCode,
  leaveRoom,
  listMembers,
  listMessagesPage,
  listQueue,
  listVoiceNotes,
  removeQueueItem,
  sendMessage,
  setNowPlaying,
} from '../lib/api'
import { deleteVoiceNoteFile, extensionForMime, uploadVoiceNote } from '../lib/voiceNotes'
import { humanizeError } from '../lib/errors'
import { supabase } from '../lib/supabase'

const MESSAGE_PAGE_SIZE = 30

function applyQueueEvent(previous, payload) {
  const { eventType, new: row, old: oldRow } = payload
  if (eventType === 'INSERT') {
    return previous.some((item) => item.id === row.id) ? previous : [...previous, row]
  }
  if (eventType === 'UPDATE') {
    // Soft-deleted rows are removed from the live list.
    if (row.deleted_at) return previous.filter((item) => item.id !== row.id)
    return previous.map((item) => (item.id === row.id ? row : item))
  }
  if (eventType === 'DELETE') {
    return previous.filter((item) => item.id !== oldRow?.id)
  }
  return previous
}

export default function RoomView({ room: initialRoom, displayName, userId, ensureGuest, onLeave }) {
  const roomId = initialRoom.id

  const [room, setRoom] = useState(initialRoom)
  const [members, setMembers] = useState([])
  const [queue, setQueue] = useState([])
  const [messages, setMessages] = useState([])
  const [voiceNotes, setVoiceNotes] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [closed, setClosed] = useState(false)
  const [sessionReady, setSessionReady] = useState(false)
  const [hasMoreMessages, setHasMoreMessages] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [voiceUploading, setVoiceUploading] = useState(false)
  const [actionError, setActionError] = useState(null)
  const [copied, setCopied] = useState(false)

  const roomRef = useRef(room)
  roomRef.current = room
  const queueRef = useRef(queue)
  queueRef.current = queue

  const voiceCall = useVoiceCall({ roomId, userId, displayName })

  const isHost = Boolean(userId && room.created_by === userId)
  const canControl = isHost || room.playback_mode === 'everyone'

  // ---- Initial load + idempotent membership --------------------------------
  useEffect(() => {
    let cancelled = false
    async function init() {
      setLoading(true)
      setLoadError(null)
      try {
        await ensureGuest(displayName)
        // Re-join through the code RPC (also un-deletes a soft leave).
        if (initialRoom.code) {
          await joinRoomWithCode(initialRoom.code, displayName)
        }

        const [freshRoom, memberRows, queueRows, messageRows, noteRows] = await Promise.all([
          getRoomById(roomId),
          listMembers(roomId),
          listQueue(roomId),
          listMessagesPage(roomId, { limit: MESSAGE_PAGE_SIZE }),
          listVoiceNotes(roomId),
        ])
        if (cancelled) return

        if (freshRoom) setRoom(freshRoom)
        setMembers(memberRows)
        setQueue(queueRows)
        setMessages(messageRows)
        setVoiceNotes(noteRows)
        setHasMoreMessages(messageRows.length === MESSAGE_PAGE_SIZE)
        setSessionReady(true)
      } catch (err) {
        if (!cancelled) setLoadError(humanizeError(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    init()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId])

  // ---- Realtime (Postgres Changes are authorized by table RLS) -------------
  useEffect(() => {
    if (!sessionReady) return undefined

    const channel = supabase.channel(`room:${roomId}`)

    channel
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` },
        (payload) => setRoom(payload.new),
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` },
        () => setClosed(true),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'queue_items', filter: `room_id=eq.${roomId}` },
        (payload) => setQueue((prev) => applyQueueEvent(prev, payload)),
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `room_id=eq.${roomId}` },
        (payload) =>
          setMessages((prev) =>
            prev.some((m) => m.id === payload.new.id) ? prev : [...prev, payload.new],
          ),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'room_members', filter: `room_id=eq.${roomId}` },
        () => {
          listMembers(roomId)
            .then(setMembers)
            .catch(() => {})
        },
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'voice_notes', filter: `room_id=eq.${roomId}` },
        (payload) =>
          setVoiceNotes((prev) =>
            prev.some((n) => n.id === payload.new.id) ? prev : [...prev, payload.new],
          ),
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'voice_notes', filter: `room_id=eq.${roomId}` },
        (payload) =>
          setVoiceNotes((prev) => prev.filter((n) => n.id !== payload.old?.id)),
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [roomId, sessionReady])

  // ---- Queue / playback actions --------------------------------------------

  const handleAddSong = useCallback(
    async (song) => {
      const item = await addQueueItem(roomId, { ...song, addedByName: displayName })
      setQueue((prev) => (prev.some((q) => q.id === item.id) ? prev : [...prev, item]))
    },
    [roomId, displayName],
  )

  const handlePlayItem = useCallback(
    async (item) => {
      if (!canControl) {
        setActionError('Only the host can start playback in host-controlled mode.')
        return
      }
      setActionError(null)
      try {
        const updated = await setNowPlaying(roomId, item)
        if (updated) setRoom(updated)
      } catch (err) {
        setActionError(humanizeError(err))
      }
    },
    [canControl, roomId],
  )

  const handleNext = useCallback(async () => {
    if (!canControl) return
    const q = queueRef.current
    const currentVideoId = roomRef.current?.current_video_id
    const currentIndex = q.findIndex((i) => i.video_id === currentVideoId)
    let next = q.find((i) => i.status === 'queued')
    if (!next && currentIndex >= 0) {
      next = q.slice(currentIndex + 1).find((i) => i.status !== 'skipped' && !i.deleted_at)
    }
    if (next) await handlePlayItem(next)
    else setActionError('No upcoming tracks in the queue.')
  }, [canControl, handlePlayItem])

  const handlePrev = useCallback(async () => {
    if (!canControl) return
    const q = queueRef.current
    const currentVideoId = roomRef.current?.current_video_id
    const currentIndex = q.findIndex((i) => i.video_id === currentVideoId)
    const previous =
      [...q.slice(0, Math.max(0, currentIndex))].reverse().find((i) => i.status === 'played') ||
      (currentIndex > 0 ? q[currentIndex - 1] : null)
    if (previous) await handlePlayItem(previous)
    else setActionError('No previous track in this session.')
  }, [canControl, handlePlayItem])

  const handleRemoveSong = useCallback(
    async (item) => {
      setQueue((prev) => prev.filter((q) => q.id !== item.id))
      try {
        await removeQueueItem(item.id)
      } catch (err) {
        setActionError(humanizeError(err))
        try {
          setQueue(await listQueue(roomId))
        } catch {
          /* noop */
        }
      }
    },
    [roomId],
  )

  // ---- Chat / voice ---------------------------------------------------------

  const handleSendMessage = useCallback(
    async (content) => {
      const saved = await sendMessage(roomId, content, displayName)
      setMessages((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]))
      return saved
    },
    [roomId, displayName],
  )

  const handleLoadOlder = useCallback(async () => {
    if (loadingOlder || !hasMoreMessages) return
    setLoadingOlder(true)
    try {
      const oldest = messages[0]?.created_at
      const older = await listMessagesPage(roomId, { before: oldest, limit: MESSAGE_PAGE_SIZE })
      setMessages((prev) => {
        const known = new Set(older.map((m) => m.id))
        return [...older, ...prev.filter((m) => !known.has(m.id))]
      })
      if (older.length < MESSAGE_PAGE_SIZE) setHasMoreMessages(false)
    } catch (err) {
      setActionError(humanizeError(err))
    } finally {
      setLoadingOlder(false)
    }
  }, [loadingOlder, hasMoreMessages, messages, roomId])

  const handleSendVoice = useCallback(
    async (result) => {
      setVoiceUploading(true)
      setActionError(null)
      try {
        const noteId =
          typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `n-${Date.now()}`
        const ext = extensionForMime(result.mimeType)
        const storagePath = await uploadVoiceNote({
          roomId,
          noteId,
          blob: result.blob,
          ext,
          contentType: result.mimeType,
        })
        const note = await createVoiceNote({
          id: noteId,
          roomId,
          senderName: displayName,
          storagePath,
          durationSeconds: result.durationSeconds,
          mimeType: result.mimeType,
          fileSizeBytes: result.blob.size,
          waveform: result.peaks,
        })
        setVoiceNotes((prev) => (prev.some((n) => n.id === note.id) ? prev : [...prev, note]))
      } catch (err) {
        setActionError(humanizeError(err))
        throw err
      } finally {
        setVoiceUploading(false)
      }
    },
    [roomId, displayName],
  )

  const handleDeleteVoice = useCallback(
    async (note) => {
      setVoiceNotes((prev) => prev.filter((n) => n.id !== note.id))
      try {
        await deleteVoiceNoteRecord(note.id)
        await deleteVoiceNoteFile(note.storage_path)
      } catch (err) {
        setActionError(humanizeError(err))
        try {
          setVoiceNotes(await listVoiceNotes(roomId))
        } catch {
          /* noop */
        }
      }
    },
    [roomId],
  )

  async function handleCopyInvite() {
    const link = `${window.location.origin}${window.location.pathname}?room=${room.code}`
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setActionError(`Copy this invite link manually: ${link}`)
    }
  }

  async function handleLeave() {
    try {
      await leaveRoom(roomId)
    } catch {
      /* best effort */
    }
    onLeave()
  }

  if (closed) {
    return (
      <div className="card state-card">
        <h2>This room has been closed.</h2>
        <p className="muted">The host ended the session.</p>
        <button type="button" className="btn btn-primary" onClick={onLeave}>Back to lobby</button>
      </div>
    )
  }

  return (
    <div className="room">
      <div className="room-topbar card">
        <button type="button" className="btn btn-ghost" onClick={handleLeave}>
          ← Leave
        </button>
        <div className="room-title-wrap">
          <h1 className="room-title" title={room.name}>{room.name}</h1>
          <div className="room-code-row">
            <code className="code-chip code-chip-lg">{room.code}</code>
            <button type="button" className="btn btn-small" onClick={handleCopyInvite}>
              {copied ? '✓ Link copied' : 'Copy invite link'}
            </button>
          </div>
        </div>
        <div className="room-members-count" title={`${members.length} member(s)`}>
          <span className="member-dot" />
          {members.length} in room
        </div>
      </div>

      {actionError && (
        <div className="notice notice-error" role="alert">
          {actionError}
          <button type="button" className="notice-close" onClick={() => setActionError(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      {loadError && (
        <div className="notice notice-error">
          {loadError}
          <button type="button" className="btn btn-small" onClick={onLeave}>Back to lobby</button>
        </div>
      )}

      {loading ? (
        <div className="card state-card">
          <span className="spinner spinner-lg" />
          <p>Joining {room.name}…</p>
        </div>
      ) : (
        <>
          <VoiceCallPanel call={voiceCall} currentUserId={userId} />

          <div className="room-grid">
            <div className="room-main">
              <PlayerCard
                room={room}
                isHost={isHost}
                canControl={canControl}
                onRoomUpdate={setRoom}
                onNext={handleNext}
                onPrev={handlePrev}
              />
              <QueuePanel
                queue={queue}
                canControl={canControl}
                isHost={isHost}
                currentUserId={userId}
                currentVideoId={room.current_video_id}
                onPlay={handlePlayItem}
                onRemove={handleRemoveSong}
                onAddSong={handleAddSong}
              />
            </div>

            <aside className="room-side">
              <ParticipantsPanel
                members={members}
                currentUserId={userId}
                callPeerIds={Object.keys(voiceCall.remoteStreams)}
              />
              <ChatPanel
                messages={messages}
                voiceNotes={voiceNotes}
                currentUserId={userId}
                displayName={displayName}
                isHost={isHost}
                hasMore={hasMoreMessages}
                loadingOlder={loadingOlder}
                onLoadOlder={handleLoadOlder}
                onSendMessage={handleSendMessage}
                onSendVoice={handleSendVoice}
                onDeleteVoice={handleDeleteVoice}
                voiceUploading={voiceUploading}
              />
            </aside>
          </div>
        </>
      )}
    </div>
  )
}
