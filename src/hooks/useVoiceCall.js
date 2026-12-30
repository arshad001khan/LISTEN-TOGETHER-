import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import {
  CALL_BROADCAST_EVENT,
  ICE_SERVERS,
  SIGNAL,
  createAudioMeter,
} from '../lib/call'

const SPEAKING_THRESHOLD = 0.07
const SPEAKING_POLL_MS = 450

// Peer-to-peer mesh voice call for a single room.
// - Signaling (SDP/ICE) travels over a PRIVATE Realtime Broadcast channel.
// - Presence tracks who is in the call and mute state.
// - Actual audio flows directly between browsers via WebRTC (never Supabase).
export function useVoiceCall({ roomId, userId, displayName }) {
  const [status, setStatus] = useState('idle') // idle | requesting | connected | error
  const [muted, setMuted] = useState(false)
  const [participants, setParticipants] = useState([])
  const [remoteStreams, setRemoteStreams] = useState({})
  const [speakingId, setSpeakingId] = useState(null)
  const [error, setError] = useState(null)

  const channelRef = useRef(null)
  const localStreamRef = useRef(null)
  const localMeterRef = useRef(null)
  const peersRef = useRef(new Map()) // peerId -> { pc, queue: RTCIceCandidate[], name }
  const metersRef = useRef(new Map())
  const mutedRef = useRef(false)
  const joinedRef = useRef(false)
  const pollRef = useRef(0)
  const identityRef = useRef({ userId, displayName })
  identityRef.current = { userId, displayName }

  // ---- signaling ----------------------------------------------------------

  function sendSignal(message) {
    const channel = channelRef.current
    if (!channel) return
    void channel
      .send({
        type: 'broadcast',
        event: CALL_BROADCAST_EVENT,
        payload: {
          from: identityRef.current.userId,
          name: identityRef.current.displayName || 'Guest',
          ...message,
        },
      })
      .catch(() => {})
  }

  function stopMeterPoll() {
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = 0
    }
  }

  function closePeer(peerId) {
    const peer = peersRef.current.get(peerId)
    if (peer) {
      try {
        peer.pc.close()
      } catch {
        /* noop */
      }
      peersRef.current.delete(peerId)
    }
    const meter = metersRef.current.get(peerId)
    if (meter) {
      meter.stop()
      metersRef.current.delete(peerId)
    }
    setRemoteStreams((prev) => {
      if (!prev[peerId]) return prev
      const next = { ...prev }
      delete next[peerId]
      return next
    })
  }

  function ensurePeer(peerId, name) {
    const existing = peersRef.current.get(peerId)
    if (existing) return existing

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const localStream = localStreamRef.current
    localStream?.getAudioTracks().forEach((track) => pc.addTrack(track, localStream))

    const peer = { pc, queue: [], name: name || 'Guest' }
    peersRef.current.set(peerId, peer)

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal({ type: SIGNAL.ICE, to: peerId, candidate: event.candidate })
      }
    }

    pc.ontrack = (event) => {
      const stream = event.streams?.[0] || new MediaStream([event.track])
      setRemoteStreams((prev) => (prev[peerId] ? prev : { ...prev, [peerId]: stream }))
      if (!metersRef.current.has(peerId)) {
        metersRef.current.set(peerId, createAudioMeter(stream))
      }
    }

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        try {
          pc.restartIce?.()
        } catch {
          /* noop */
        }
      }
      if (pc.connectionState === 'closed') closePeer(peerId)
    }

    return peer
  }

  // Deterministic glare-free negotiation: the lexicographically smaller user
  // id is the offerer for each pair.
  function maybeOffer(peerId) {
    const me = identityRef.current.userId
    if (!me || !peerId || me >= peerId) return
    const peer = ensurePeer(peerId)
    if (peer.pc.signalingState !== 'stable') return

    peer.pc
      .createOffer()
      .then((offer) => peer.pc.setLocalDescription(offer))
      .then(() => {
        sendSignal({ type: SIGNAL.OFFER, to: peerId, sdp: peer.pc.localDescription })
      })
      .catch(() => {})
  }

  async function flushCandidates(peer) {
    while (peer.queue.length) {
      const candidate = peer.queue.shift()
      try {
        await peer.pc.addIceCandidate(candidate)
      } catch {
        /* noop */
      }
    }
  }

  async function handleSignal(message) {
    const data = message?.payload ?? message
    if (!data || data.from === identityRef.current.userId) return
    const from = data.from
    if (data.to && data.to !== identityRef.current.userId) return

    if (data.type === SIGNAL.OFFER) {
      const peer = ensurePeer(from, data.name)
      await peer.pc.setRemoteDescription(new RTCSessionDescription(data.sdp))
      await flushCandidates(peer)
      const answer = await peer.pc.createAnswer()
      await peer.pc.setLocalDescription(answer)
      sendSignal({ type: SIGNAL.ANSWER, to: from, sdp: answer })
      return
    }

    if (data.type === SIGNAL.ANSWER) {
      const peer = peersRef.current.get(from)
      if (peer && peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setRemoteDescription(new RTCSessionDescription(data.sdp))
        await flushCandidates(peer)
      }
      return
    }

    if (data.type === SIGNAL.ICE) {
      const peer = peersRef.current.get(from)
      if (!peer) return
      const candidate = new RTCIceCandidate(data.candidate)
      if (peer.pc.remoteDescription) {
        try {
          await peer.pc.addIceCandidate(candidate)
        } catch {
          /* noop */
        }
      } else {
        peer.queue.push(candidate)
      }
      return
    }

    if (data.type === SIGNAL.LEAVE) {
      closePeer(from)
      return
    }

    if (data.type === SIGNAL.MUTE) {
      setParticipants((prev) =>
        prev.map((p) => (p.id === from ? { ...p, muted: Boolean(data.muted) } : p)),
      )
    }
  }

  function syncPresence() {
    const channel = channelRef.current
    if (!channel) return

    const state = channel.presenceState()
    const byId = new Map()
    Object.values(state).forEach((entries) => {
      entries.forEach((p) => {
        if (p?.user_id && !byId.has(p.user_id)) {
          byId.set(p.user_id, {
            id: p.user_id,
            name: p.name || 'Guest',
            muted: Boolean(p.muted),
          })
        }
      })
    })

    const list = [...byId.values()]
    setParticipants(list)

    for (const p of list) {
      if (p.id === identityRef.current.userId) continue
      if (!peersRef.current.has(p.id)) {
        ensurePeer(p.id, p.name)
        maybeOffer(p.id)
      }
    }
    for (const peerId of [...peersRef.current.keys()]) {
      if (!byId.has(peerId)) closePeer(peerId)
    }
  }

  function startMeterPoll() {
    stopMeterPoll()
    pollRef.current = setInterval(() => {
      let loudId = null
      let loudLevel = SPEAKING_THRESHOLD
      for (const [id, meter] of metersRef.current.entries()) {
        const level = meter.getLevel()
        if (level > loudLevel) {
          loudLevel = level
          loudId = id
        }
      }
      setSpeakingId(loudId)
    }, SPEAKING_POLL_MS)
  }

  function cleanupCall() {
    stopMeterPoll()
    for (const id of [...peersRef.current.keys()]) closePeer(id)
    if (localMeterRef.current) {
      localMeterRef.current.stop()
      localMeterRef.current = null
    }
    try {
      localStreamRef.current?.getTracks().forEach((track) => track.stop())
    } catch {
      /* noop */
    }
    localStreamRef.current = null
    const channel = channelRef.current
    if (channel) {
      try {
        channel.untrack?.()
      } catch {
        /* noop */
      }
      void supabase.removeChannel(channel).catch(() => {})
    }
    channelRef.current = null
    joinedRef.current = false
    setRemoteStreams({})
    setParticipants([])
    setSpeakingId(null)
    setMuted(false)
  }

  async function join() {
    if (joinedRef.current || status === 'requesting') return
    setError(null)
    setStatus('requesting')

    try {
      if (typeof RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('Voice calling (WebRTC) is not supported in this browser.')
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      localStreamRef.current = stream
      localMeterRef.current = createAudioMeter(stream)

      const channel = supabase.channel(`call:${roomId}`, { config: { private: true } })
      channelRef.current = channel

      channel.on('broadcast', { event: CALL_BROADCAST_EVENT }, (message) => {
        void handleSignal(message).catch(() => {})
      })
      channel.on('presence', { event: 'sync' }, () => syncPresence())
      channel.on('presence', { event: 'leave' }, () => syncPresence())

      await new Promise((resolve, reject) => {
        channel.subscribe((subscriptionStatus, err) => {
          if (subscriptionStatus === 'SUBSCRIBED') resolve()
          else if (
            subscriptionStatus === 'CHANNEL_ERROR' ||
            subscriptionStatus === 'TIMED_OUT' ||
            subscriptionStatus === 'CLOSED'
          ) {
            reject(new Error(err?.message || `Call channel failed: ${subscriptionStatus}`))
          }
        })
      })

      await channel.track({
        user_id: userId,
        name: displayName || 'Guest',
        muted: false,
        joined_at: new Date().toISOString(),
      })

      joinedRef.current = true
      mutedRef.current = false
      setMuted(false)
      setStatus('connected')
      startMeterPoll()
    } catch (err) {
      const name = err?.name || ''
      setError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Microphone permission was denied. Allow microphone access for this site, then retry.'
          : err?.message || 'Could not join the voice call.',
      )
      setStatus('error')
      cleanupCall()
      setStatus('idle')
    }
  }

  async function leave() {
    const channel = channelRef.current
    if (channel && joinedRef.current) {
      try {
        await channel.send({
          type: 'broadcast',
          event: CALL_BROADCAST_EVENT,
          payload: {
            from: identityRef.current.userId,
            name: identityRef.current.displayName || 'Guest',
            type: SIGNAL.LEAVE,
          },
        })
      } catch {
        /* noop */
      }
    }
    cleanupCall()
    setStatus('idle')
  }

  function toggleMute() {
    const next = !mutedRef.current
    mutedRef.current = next
    const track = localStreamRef.current?.getAudioTracks?.()[0]
    if (track) track.enabled = !next
    setMuted(next)
    try {
      void channelRef.current?.track({
        user_id: identityRef.current.userId,
        name: identityRef.current.displayName || 'Guest',
        muted: next,
        joined_at: new Date().toISOString(),
      })
    } catch {
      /* noop */
    }
    sendSignal({ type: SIGNAL.MUTE, muted: next })
  }

  // Unmount safety: release hardware + sockets.
  useEffect(
    () => () => {
      if (joinedRef.current) cleanupCall()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  return {
    status,
    isRequesting: status === 'requesting',
    isConnected: status === 'connected',
    muted,
    participants,
    remoteStreams,
    speakingId,
    error,
    join,
    leave,
    toggleMute,
  }
}
