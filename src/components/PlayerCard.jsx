import { useCallback, useEffect, useRef, useState } from 'react'
import YouTubePlayer from './YouTubePlayer.jsx'
import { setPlaybackMode, updatePlayback } from '../lib/api'
import { humanizeError } from '../lib/errors'
import {
  DRIFT_HARD_SECONDS,
  DRIFT_SOFT_SECONDS,
  SYNC_TICK_MS,
  createEventId,
  driftSeconds,
  expectedPosition,
  formatClock,
} from '../lib/playback'

const YT_ENDED = 0
const YT_PLAYING = 1
const YT_PAUSED = 2
const YT_BUFFERING = 3

export default function PlayerCard({ room, canControl, isHost, onRoomUpdate, onNext, onPrev }) {
  const playerRef = useRef(null)
  const [ready, setReady] = useState(false)
  const [ytState, setYtState] = useState(-1)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const [scrub, setScrub] = useState(null)
  const [gesture, setGesture] = useState(false)
  const [drift, setDrift] = useState(0)
  const [modeBusy, setModeBusy] = useState(false)
  const [actionError, setActionError] = useState(null)

  const roomRef = useRef(room)
  roomRef.current = room
  const scrubbingRef = useRef(false)
  const lastCorrectionRef = useRef(0)
  const appliedRef = useRef({ version: null, videoId: null })

  const applyRemote = useCallback((nextRoom) => {
    const player = playerRef.current
    if (!player || !nextRoom?.current_video_id) return
    const expected = expectedPosition(nextRoom)
    try {
      const currentVideo = player.getVideoData?.()?.video_id
      if (currentVideo !== nextRoom.current_video_id) {
        player.loadVideoById({ videoId: nextRoom.current_video_id, startSeconds: expected })
      } else {
        const localTime = player.getCurrentTime?.() ?? 0
        if (Math.abs(localTime - expected) > DRIFT_SOFT_SECONDS) {
          player.seekTo(expected, true)
        }
      }
      if (nextRoom.is_playing) player.playVideo?.()
      else player.pauseVideo?.()
    } catch {
      /* player not ready */
    }
    appliedRef.current = {
      version: nextRoom.playback_version,
      videoId: nextRoom.current_video_id,
    }
  }, [])

  // Apply authoritative state whenever the version / video changes.
  useEffect(() => {
    if (!ready || !room) return
    if (
      appliedRef.current.version === room.playback_version &&
      appliedRef.current.videoId === room.current_video_id
    ) {
      return
    }
    applyRemote(room)
  }, [ready, room, applyRemote])

  // Local clock + drift correction loop (does NOT broadcast periodic time).
  useEffect(() => {
    if (!ready) return undefined
    const timer = setInterval(() => {
      const player = playerRef.current
      const currentRoom = roomRef.current
      if (!player || !currentRoom) return

      let time = 0
      let total = 0
      let state = -1
      try {
        time = player.getCurrentTime?.() ?? 0
        total = player.getDuration?.() ?? 0
        state = player.getPlayerState?.()
      } catch {
        return
      }

      if (!scrubbingRef.current) setCurrent(time)
      if (Number.isFinite(total) && total > 0) setDuration(total)
      setYtState(state)

      const expected = expectedPosition(currentRoom)
      setDrift(driftSeconds(time, expected))

      if (currentRoom.is_playing && state !== YT_PLAYING && state !== YT_BUFFERING) {
        // Autoplay with sound was likely blocked by the browser.
        setGesture(true)
      } else if (state === YT_PLAYING) {
        setGesture(false)
      }

      const now = Date.now()
      const magnitude = Math.abs(time - expected)
      if (
        !scrubbingRef.current &&
        currentRoom.is_playing &&
        state === YT_PLAYING &&
        magnitude > DRIFT_SOFT_SECONDS &&
        now - lastCorrectionRef.current > 3000
      ) {
        try {
          player.seekTo(expected, true)
          lastCorrectionRef.current = now
        } catch {
          /* noop */
        }
      }
    }, SYNC_TICK_MS)
    return () => clearInterval(timer)
  }, [ready])

  const handleReady = useCallback((player) => {
    playerRef.current = player
    setReady(true)
  }, [])

  const handleStateChange = useCallback(
    (state) => {
      setYtState(state)
      if (state === YT_PLAYING) setGesture(false)
      if (state === YT_ENDED && canControl) onNext?.()
    },
    [canControl, onNext],
  )

  const localGesturePlay = useCallback(() => {
    try {
      playerRef.current?.playVideo()
    } catch {
      /* noop */
    }
    setGesture(false)
  }, [])

  async function handleTogglePlay() {
    if (!canControl) {
      setActionError('Only the host can control playback in this room.')
      return
    }
    const currentRoom = roomRef.current
    if (!currentRoom?.current_video_id) return
    setActionError(null)

    const nextPlaying = !currentRoom.is_playing
    const player = playerRef.current
    const position = player?.getCurrentTime?.() ?? currentRoom.position_seconds ?? 0
    try {
      if (nextPlaying) player?.playVideo?.()
      else player?.pauseVideo?.()

      const updated = await updatePlayback(currentRoom.id, {
        isPlaying: nextPlaying,
        position,
        eventId: createEventId(),
        videoId: currentRoom.current_video_id,
        title: currentRoom.current_video_title,
        expectedVersion: currentRoom.playback_version,
      })
      onRoomUpdate?.(updated)
    } catch (err) {
      setActionError(humanizeError(err))
    }
  }

  function handleScrub(event) {
    const value = Number(event.target.value)
    setScrub(value)
    scrubbingRef.current = true
    try {
      playerRef.current?.seekTo(value, true)
    } catch {
      /* noop */
    }
  }

  async function commitSeek() {
    const value = scrub ?? current
    scrubbingRef.current = false
    setScrub(null)
    if (!canControl || !roomRef.current?.current_video_id) return
    const currentRoom = roomRef.current
    setActionError(null)
    try {
      const updated = await updatePlayback(currentRoom.id, {
        position: value,
        isPlaying: currentRoom.is_playing,
        eventId: createEventId(),
        videoId: currentRoom.current_video_id,
        title: currentRoom.current_video_title,
        expectedVersion: currentRoom.playback_version,
      })
      onRoomUpdate?.(updated)
    } catch (err) {
      setActionError(humanizeError(err))
    }
  }

  async function changeMode(mode) {
    if (!isHost || modeBusy) return
    setModeBusy(true)
    setActionError(null)
    try {
      const updated = await setPlaybackMode(room.id, mode)
      onRoomUpdate?.(updated)
    } catch (err) {
      setActionError(humanizeError(err))
    } finally {
      setModeBusy(false)
    }
  }

  const shownTime = scrub ?? current
  const inSync = Math.abs(drift) <= DRIFT_SOFT_SECONDS
  const hardDrift = Math.abs(drift) > DRIFT_HARD_SECONDS

  return (
    <section className="card player-card">
      <div className="player-stage">
        {room.current_video_id ? (
          <YouTubePlayer
            initialVideoId={room.current_video_id}
            onReady={handleReady}
            onStateChange={handleStateChange}
          />
        ) : (
          <div className="player-empty">
            <span className="player-empty-icon">♫</span>
            <p>No track playing yet</p>
            <span>Add a YouTube link from the queue to start listening together.</span>
          </div>
        )}

        {gesture && room.current_video_id && (
          <button type="button" className="gesture-overlay" onClick={localGesturePlay}>
            <span className="gesture-play">▶</span>
            <span>Play to join</span>
            <small>Your browser blocked autoplay — tap to start audio on this device.</small>
          </button>
        )}
      </div>

      <div className="now-playing-bar">
        <div className="now-playing-meta">
          <span className="now-playing-label">Now playing</span>
          <span className="now-playing-title" title={room.current_video_title}>
            {room.current_video_title || 'Nothing queued'}
          </span>
          {room.controller_name && (
            <span className="controller-line">
              Last action by {room.controller_name}
              {room.playback_mode === 'everyone' ? ' · everyone can control' : ' · host controlled'}
            </span>
          )}
        </div>
      </div>

      <div className="sync-controls">
        <button
          type="button"
          className="ctrl-btn"
          onClick={() => onPrev?.()}
          disabled={!canControl}
          title={canControl ? 'Previous track' : 'Only the host can change tracks'}
        >
          ⏮
        </button>
        <button
          type="button"
          className="ctrl-btn ctrl-play"
          onClick={handleTogglePlay}
          disabled={!canControl || !room.current_video_id}
          title={canControl ? (room.is_playing ? 'Pause for everyone' : 'Play for everyone') : 'Host only'}
        >
          {room.is_playing ? '⏸' : '▶'}
        </button>
        <button
          type="button"
          className="ctrl-btn"
          onClick={() => onNext?.()}
          disabled={!canControl}
          title={canControl ? 'Next track' : 'Only the host can change tracks'}
        >
          ⏭
        </button>

        <span className="time-code">{formatClock(shownTime)}</span>
        <input
          className="seek-bar"
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(shownTime, duration || shownTime)}
          onChange={handleScrub}
          onPointerUp={commitSeek}
          onKeyUp={(e) => {
            if (e.key === 'Enter' || e.key.startsWith('Arrow')) commitSeek()
          }}
          disabled={!room.current_video_id}
          aria-label="Playback position"
        />
        <span className="time-code">{formatClock(duration)}</span>
      </div>

      <div className="player-footer-row">
        <span className={`sync-pill ${hardDrift ? 'sync-bad' : inSync ? 'sync-ok' : 'sync-warn'}`}>
          <span className="sync-dot" />
          {hardDrift ? 'Re-syncing…' : inSync ? 'In sync' : 'Fine-tuning…'}
        </span>

        <div className="mode-switch" role="group" aria-label="Playback permission mode">
          <button
            type="button"
            className={room.playback_mode === 'host' ? 'mode-btn active' : 'mode-btn'}
            onClick={() => changeMode('host')}
            disabled={!isHost || modeBusy}
            title={isHost ? 'Only the host controls playback' : 'Only the host can change this'}
          >
            👑 Host only
          </button>
          <button
            type="button"
            className={room.playback_mode === 'everyone' ? 'mode-btn active' : 'mode-btn'}
            onClick={() => changeMode('everyone')}
            disabled={!isHost || modeBusy}
            title={isHost ? 'Every member can control playback' : 'Only the host can change this'}
          >
            👥 Everyone
          </button>
        </div>
      </div>

      {!canControl && (
        <p className="control-hint">🔒 This room is host-controlled. You can still queue songs and chat.</p>
      )}
      {actionError && <p className="inline-error" role="alert">{actionError}</p>}
    </section>
  )
}
