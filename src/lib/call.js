// WebRTC / voice-call helpers. Audio never goes through Supabase Realtime —
// Realtime only carries small SDP/ICE signaling messages and presence.

// Free STUN servers for NAT traversal in small peer-to-peer rooms.
// For restrictive networks / larger rooms, add a TURN server (see README).
export const ICE_SERVERS = [
  {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
    ],
  },
]

export const CALL_BROADCAST_EVENT = 'call-signal'

// Signaling message types exchanged over the private call channel.
export const SIGNAL = {
  JOIN: 'join',
  OFFER: 'offer',
  ANSWER: 'answer',
  ICE: 'ice',
  LEAVE: 'leave',
  MUTE: 'mute',
}

// Builds a lightweight volume meter for a MediaStream (active-speaker UI).
export function createAudioMeter(stream) {
  const AudioCtx =
    typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)
  if (!AudioCtx) return { getLevel: () => 0, stop() {} }

  const ctx = new AudioCtx()
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 256
  analyser.smoothingTimeConstant = 0.6
  source.connect(analyser)
  const data = new Uint8Array(analyser.frequencyBinCount)

  return {
    getLevel() {
      try {
        analyser.getByteFrequencyData(data)
        let sum = 0
        for (let i = 0; i < data.length; i += 1) sum += data[i]
        return sum / data.length / 255 // 0..1
      } catch {
        return 0
      }
    },
    stop() {
      try {
        source.disconnect()
      } catch {
        /* noop */
      }
      ctx.close().catch(() => {})
    },
  }
}
