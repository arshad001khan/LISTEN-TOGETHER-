import { supabase } from './supabase'

// All privileged operations go through SECURITY DEFINER RPCs that enforce
// invite codes, membership, host/mode authorization and atomic updates.
// Direct table access is only used where RLS policies authorize it
// (queue insert, message insert, voice-note metadata insert, reads).

function one(data) {
  return Array.isArray(data) ? data[0] ?? null : data ?? null
}

// ---------------------------------------------------------------------------
// Connection / setup check
// ---------------------------------------------------------------------------

export async function checkConnection() {
  try {
    const { error } = await supabase.from('rooms').select('id').limit(1)

    if (error) {
      if (
        error.code === 'PGRST205' ||
        /Could not find the table|relation .* does not exist|schema cache/i.test(error.message)
      ) {
        return { connected: true, schema: false, hardened: false, detail: error.message }
      }

      // Permission errors still prove the API + key work (RLS is active).
      if (error.code === '42501' || /permission denied|row-level security/i.test(error.message)) {
        return { connected: true, schema: true, hardened: false }
      }

      return { connected: true, schema: false, hardened: false, detail: error.message, code: error.code }
    }

    // Baseline tables exist. Probe for the 002 hardening column to tell whether
    // migrations 002+ have been applied (read-only metadata query).
    const { error: columnError } = await supabase
      .from('rooms')
      .select('is_private')
      .limit(1)

    if (
      columnError &&
      (columnError.code === '42703' ||
        columnError.code === 'PGRST204' ||
        /column .* does not exist|could not find the .*column/i.test(columnError.message))
    ) {
      return { connected: true, schema: true, hardened: false }
    }

    return { connected: true, schema: true, hardened: true }
  } catch (err) {
    return { connected: false, schema: false, hardened: false, detail: err.message }
  }
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

export async function listRooms() {
  const { data, error } = await supabase
    .from('rooms')
    .select('*')
    .eq('is_active', true)
    .order('created_at', { ascending: false })
    .limit(30)
  if (error) throw error
  return data ?? []
}

export async function getRoomById(roomId) {
  const { data, error } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', roomId)
    .maybeSingle()
  if (error) throw error
  return data
}

// Server generates the invite code and creates the host membership atomically.
export async function createRoom({ name, description, displayName, isPrivate = false }) {
  const { data, error } = await supabase.rpc('create_room', {
    p_name: name.trim(),
    p_description: description?.trim() || null,
    p_display_name: (displayName || 'Guest').trim().slice(0, 40) || 'Guest',
    p_is_private: Boolean(isPrivate),
  })
  if (error) throw error
  return one(data)
}

// The ONLY join path: the database verifies the invite code.
export async function joinRoomWithCode(code, displayName) {
  const { data, error } = await supabase.rpc('join_room_with_code', {
    p_code: String(code || '').trim().toUpperCase(),
    p_display_name: (displayName || 'Guest').trim().slice(0, 40) || 'Guest',
  })
  if (error) throw error
  return one(data)
}

// Soft leave (sets left_at); realtime UPDATE propagates the removal.
export async function leaveRoom(roomId) {
  const { error } = await supabase.rpc('leave_room', { p_room_id: roomId })
  if (error) throw error
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export async function listMembers(roomId) {
  const { data, error } = await supabase
    .from('room_members')
    .select('*')
    .eq('room_id', roomId)
    .is('left_at', null)
    .order('joined_at', { ascending: true })
  if (error) throw error
  return data ?? []
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

export async function listQueue(roomId) {
  const { data, error } = await supabase
    .from('queue_items')
    .select('*')
    .eq('room_id', roomId)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data ?? []
}

export async function addQueueItem(roomId, item) {
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const { data, error } = await supabase
    .from('queue_items')
    .insert({
      room_id: roomId,
      video_id: item.videoId,
      title: item.title || 'Unknown track',
      channel_title: item.channelTitle || null,
      thumbnail_url: item.thumbnail || null,
      added_by: user?.id ?? null,
      added_by_name: item.addedByName || 'Guest',
    })
    .select('*')
    .single()
  if (error) throw error
  return data
}

// Soft remove via authorized RPC (author or host).
export async function removeQueueItem(itemId) {
  const { error } = await supabase.rpc('remove_queue_item', { p_item_id: itemId })
  if (error) throw error
}

// Atomic track switch + queue status update; authorization follows room mode.
export async function setNowPlaying(roomId, item) {
  const { data, error } = await supabase.rpc('set_now_playing', {
    p_room: roomId,
    p_item: item.id,
  })
  if (error) throw error
  return one(data)
}

// Versioned transport update (play / pause / resume / seek).
export async function updatePlayback(
  roomId,
  { videoId = null, title = null, isPlaying = null, position = null, eventId = null, expectedVersion = null } = {},
) {
  const { data, error } = await supabase.rpc('update_playback', {
    p_room: roomId,
    p_video_id: videoId,
    p_title: title,
    p_is_playing: isPlaying,
    p_position: position,
    p_event_id: eventId,
    p_expected_version: expectedVersion,
  })
  if (error) throw error
  return one(data)
}

export async function setPlaybackMode(roomId, mode) {
  const { data, error } = await supabase.rpc('set_playback_mode', {
    p_room: roomId,
    p_mode: mode,
  })
  if (error) throw error
  return one(data)
}

// ---------------------------------------------------------------------------
// Text messages (keyset pagination by created_at)
// ---------------------------------------------------------------------------

export async function listMessagesPage(roomId, { before = null, limit = 30 } = {}) {
  let query = supabase
    .from('messages')
    .select('*')
    .eq('room_id', roomId)

  if (before) query = query.lt('created_at', before)

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error
  // Returned newest-first from SQL; reverse to ascending for rendering.
  return (data ?? []).slice().reverse()
}

export async function sendMessage(roomId, content, displayName) {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('You must be signed in to chat.')

  const { data, error } = await supabase
    .from('messages')
    .insert({
      room_id: roomId,
      user_id: user.id,
      display_name: (displayName || 'Guest').trim().slice(0, 40) || 'Guest',
      content: content.trim().slice(0, 500),
    })
    .select('*')
    .single()
  if (error) throw error
  return data
}

// ---------------------------------------------------------------------------
// Voice note metadata (audio bytes are in Storage, referenced by storage_path)
// ---------------------------------------------------------------------------

export async function listVoiceNotes(roomId) {
  const { data, error } = await supabase
    .from('voice_notes')
    .select('*')
    .eq('room_id', roomId)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
    .limit(200)
  if (error) throw error
  return data ?? []
}

export async function createVoiceNote(note) {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('You must be signed in to send a voice note.')

  const { data, error } = await supabase
    .from('voice_notes')
    .insert({
      id: note.id,
      room_id: note.roomId,
      sender_id: user.id,
      sender_name: (note.senderName || 'Guest').slice(0, 40),
      storage_path: note.storagePath,
      duration_seconds: note.durationSeconds,
      mime_type: note.mimeType || 'audio/webm',
      file_size_bytes: note.fileSizeBytes ?? null,
      waveform: note.waveform ?? null,
    })
    .select('*')
    .single()
  if (error) throw error
  return data
}

export async function deleteVoiceNote(noteId) {
  const { error } = await supabase.from('voice_notes').delete().eq('id', noteId)
  if (error) throw error
}
