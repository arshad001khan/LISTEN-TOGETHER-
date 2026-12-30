import { beforeEach, describe, expect, it, vi } from 'vitest'

// Mock the Supabase client so the real module (and its env check) never loads.
vi.mock('./supabase', () => ({
  supabase: {
    auth: { getUser: vi.fn() },
    rpc: vi.fn(),
    from: vi.fn(),
  },
}))

import { supabase } from './supabase'
import {
  addQueueItem,
  createRoom,
  joinRoomWithCode,
  leaveRoom,
  listMembers,
  listQueue,
  removeQueueItem,
  sendMessage,
  setNowPlaying,
  setPlaybackMode,
  updatePlayback,
} from './api'

const USER = { id: '00000000-0000-0000-0000-000000000001' }
let lastChain

function makeChain() {
  const q = {
    _rows: [],
    select: vi.fn(() => q),
    insert: vi.fn(() => q),
    update: vi.fn(() => q),
    delete: vi.fn(() => q),
    upsert: vi.fn(() => q),
    eq: vi.fn(() => q),
    lt: vi.fn(() => q),
    order: vi.fn(() => q),
    limit: vi.fn(() => q),
    is: vi.fn(() => q),
    maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    single: vi.fn(async () => ({ data: { id: 'row-1' }, error: null })),
  }
  // Make the chain thenable for queries awaited without .single().
  q.then = (onFulfilled) =>
    Promise.resolve({ data: q._rows, error: null }).then(onFulfilled)
  return q
}

beforeEach(() => {
  vi.clearAllMocks()
  lastChain = null
  supabase.auth.getUser.mockResolvedValue({ data: { user: USER } })
  supabase.rpc.mockResolvedValue({ data: { id: 'room-1' }, error: null })
  supabase.from.mockImplementation(() => {
    lastChain = makeChain()
    return lastChain
  })
})

describe('privileged operations use secured RPCs', () => {
  it('creates rooms via create_room RPC (never a direct table insert)', async () => {
    await createRoom({ name: 'N', description: 'D', displayName: 'Alex', isPrivate: true })
    expect(supabase.rpc).toHaveBeenCalledWith(
      'create_room',
      expect.objectContaining({ p_name: 'N', p_is_private: true, p_display_name: 'Alex' }),
    )
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('joins via join_room_with_code and normalizes the code', async () => {
    const room = await joinRoomWithCode('abc123', 'Alex')
    expect(supabase.rpc).toHaveBeenCalledWith('join_room_with_code', {
      p_code: 'ABC123',
      p_display_name: 'Alex',
    })
    expect(room).toEqual({ id: 'room-1' })
  })

  it('leaves via leave_room RPC', async () => {
    await leaveRoom('r1')
    expect(supabase.rpc).toHaveBeenCalledWith('leave_room', { p_room_id: 'r1' })
  })

  it('switches tracks via set_now_playing RPC', async () => {
    await setNowPlaying('r1', { id: 'q1', video_id: 'v' })
    expect(supabase.rpc).toHaveBeenCalledWith('set_now_playing', { p_room: 'r1', p_item: 'q1' })
  })

  it('updates playback via versioned update_playback RPC', async () => {
    await updatePlayback('r1', {
      isPlaying: true,
      position: 12,
      eventId: 'e1',
      videoId: 'v',
      title: 't',
    })
    expect(supabase.rpc).toHaveBeenCalledWith(
      'update_playback',
      expect.objectContaining({
        p_room: 'r1',
        p_is_playing: true,
        p_position: 12,
        p_event_id: 'e1',
      }),
    )
  })

  it('changes permission mode via set_playback_mode RPC', async () => {
    await setPlaybackMode('r1', 'everyone')
    expect(supabase.rpc).toHaveBeenCalledWith('set_playback_mode', {
      p_room: 'r1',
      p_mode: 'everyone',
    })
  })

  it('removes queue items via remove_queue_item RPC', async () => {
    await removeQueueItem('q1')
    expect(supabase.rpc).toHaveBeenCalledWith('remove_queue_item', { p_item_id: 'q1' })
  })

  it('never writes room_members directly (join is RPC-only)', async () => {
    await joinRoomWithCode('ABC123', 'Alex')
    const tables = supabase.from.mock.calls.map((call) => call[0])
    expect(tables).not.toContain('room_members')
  })
})

describe('identity is derived from the auth session, not arguments', () => {
  it('sendMessage stamps the authenticated user id', async () => {
    await sendMessage('r1', 'hello', 'Alex')
    expect(supabase.from).toHaveBeenCalledWith('messages')
    const payload = lastChain.insert.mock.calls[0][0]
    expect(payload).toMatchObject({
      room_id: 'r1',
      content: 'hello',
      user_id: USER.id,
      display_name: 'Alex',
    })
  })

  it('addQueueItem stamps added_by from the session', async () => {
    await addQueueItem('r1', {
      videoId: 'v1',
      title: 'T',
      channelTitle: 'C',
      thumbnail: 'img',
      addedByName: 'Alex',
    })
    const payload = lastChain.insert.mock.calls[0][0]
    expect(payload).toMatchObject({ room_id: 'r1', video_id: 'v1', added_by: USER.id })
  })
})

describe('soft-delete / soft-leave filters are applied', () => {
  it('listQueue excludes soft-deleted items', async () => {
    await listQueue('r1')
    expect(lastChain.eq).toHaveBeenCalledWith('room_id', 'r1')
    expect(lastChain.is).toHaveBeenCalledWith('deleted_at', null)
  })

  it('listMembers excludes soft-left members', async () => {
    await listMembers('r1')
    expect(lastChain.is).toHaveBeenCalledWith('left_at', null)
  })
})
