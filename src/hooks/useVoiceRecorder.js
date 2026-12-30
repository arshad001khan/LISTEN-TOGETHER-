import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MAX_VOICE_SECONDS,
  isVoiceRecordingSupported,
  pickRecorderMimeType,
} from '../lib/voiceNotes'

// MediaRecorder-based voice note capture with a live level meter.
// Produces { blob, durationSeconds, mimeType, peaks } — never raw audio in DB.
export function useVoiceRecorder(maxSeconds = MAX_VOICE_SECONDS) {
  const supported = isVoiceRecordingSupported()
  const [status, setStatus] = useState('idle') // idle | recording
  const [elapsed, setElapsed] = useState(0)
  const [levels, setLevels] = useState([])
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)

  const recorderRef = useRef(null)
  const chunksRef = useRef([])
  const streamRef = useRef(null)
  const audioCtxRef = useRef(null)
  const rafRef = useRef(0)
  const timerRef = useRef(null)
  const startedAtRef = useRef(0)
  const levelsRef = useRef([])
  const stoppedRef = useRef(false)

  const teardown = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop())
    } catch {
      /* noop */
    }
    streamRef.current = null
    try {
      audioCtxRef.current?.close()
    } catch {
      /* noop */
    }
    audioCtxRef.current = null
  }, [])

  useEffect(() => () => teardown(), [teardown])

  const start = useCallback(async () => {
    if (!supported) {
      setError('Voice recording is not supported in this browser.')
      return false
    }
    setError(null)
    setResult(null)
    stoppedRef.current = false
    levelsRef.current = []
    setLevels([])

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      streamRef.current = stream

      const mimeType = pickRecorderMimeType()
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      recorderRef.current = recorder
      chunksRef.current = []

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data)
      }

      recorder.onstop = () => {
        if (stoppedRef.current) return
        stoppedRef.current = true
        const type = recorder.mimeType || mimeType || 'audio/webm'
        const blob = new Blob(chunksRef.current, { type })
        const durationSeconds = Math.min(
          maxSeconds,
          Math.max(0.5, (Date.now() - startedAtRef.current) / 1000),
        )
        const peaks = levelsRef.current.slice(-64)
        teardown()
        setStatus('idle')
        setElapsed(0)
        setLevels([])
        setResult({ blob, durationSeconds, mimeType: type, peaks })
      }

      // Live waveform levels.
      const AudioCtx = window.AudioContext || window.webkitAudioContext
      if (AudioCtx) {
        const ctx = new AudioCtx()
        audioCtxRef.current = ctx
        const source = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 128
        analyser.smoothingTimeConstant = 0.55
        source.connect(analyser)
        const data = new Uint8Array(analyser.frequencyBinCount)
        const tick = () => {
          analyser.getByteFrequencyData(data)
          let sum = 0
          for (let i = 0; i < data.length; i += 1) sum += data[i]
          const level = Math.min(1, sum / data.length / 170)
          levelsRef.current = [...levelsRef.current.slice(-55), level]
          setLevels(levelsRef.current)
          rafRef.current = requestAnimationFrame(tick)
        }
        tick()
      }

      startedAtRef.current = Date.now()
      setElapsed(0)
      timerRef.current = setInterval(() => {
        const seconds = (Date.now() - startedAtRef.current) / 1000
        setElapsed(Math.min(seconds, maxSeconds))
        if (seconds >= maxSeconds && recorderRef.current?.state === 'recording') {
          try {
            recorderRef.current.stop()
          } catch {
            /* noop */
          }
        }
      }, 200)

      recorder.start(250)
      setStatus('recording')
      return true
    } catch (err) {
      teardown()
      setStatus('idle')
      const name = err?.name || ''
      setError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Microphone permission was denied. Allow microphone access in your browser/site settings.'
          : err?.message || 'Could not start recording.',
      )
      return false
    }
  }, [supported, maxSeconds, teardown])

  const stop = useCallback(() => {
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        /* noop */
      }
    }
  }, [])

  const cancel = useCallback(() => {
    stoppedRef.current = true
    try {
      recorderRef.current?.stop()
    } catch {
      /* noop */
    }
    teardown()
    chunksRef.current = []
    setStatus('idle')
    setElapsed(0)
    setLevels([])
    setResult(null)
  }, [teardown])

  const clearResult = useCallback(() => setResult(null), [])

  return {
    supported,
    status,
    isRecording: status === 'recording',
    elapsed,
    levels,
    error,
    result,
    maxSeconds,
    start,
    stop,
    cancel,
    clearResult,
  }
}
