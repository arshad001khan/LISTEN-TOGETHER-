import { useEffect, useRef } from 'react'
import { loadYouTubeAPI } from '../lib/youtube'

// Persistent YouTube IFrame player. The parent owns the instance via onReady
// and drives loadVideoById / seekTo / play / pause so synchronized state is
// not reset by React re-renders. Native controls are disabled; the app's own
// sync control bar is the single source of playback commands.
export default function YouTubePlayer({ initialVideoId, onReady, onStateChange, onError }) {
  const frameRef = useRef(null)
  const playerRef = useRef(null)
  const callbacksRef = useRef({ onReady, onStateChange, onError })
  callbacksRef.current = { onReady, onStateChange, onError }

  useEffect(() => {
    let cancelled = false
    let player = null

    loadYouTubeAPI()
      .then((YT) => {
        if (cancelled || !frameRef.current) return

        const mount = document.createElement('div')
        mount.className = 'player-host'
        frameRef.current.replaceChildren(mount)

        player = new YT.Player(mount, {
          videoId: initialVideoId || undefined,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            rel: 0,
            fs: 0,
            modestbranding: 1,
            playsinline: 1,
          },
          events: {
            onReady: (event) => {
              playerRef.current = event.target
              callbacksRef.current.onReady?.(event.target)
            },
            onStateChange: (event) => {
              callbacksRef.current.onStateChange?.(event.data, event.target)
            },
            onError: (event) => callbacksRef.current.onError?.(event.data),
          },
        })
        playerRef.current = player
      })
      .catch(() => {
        /* YouTube API unavailable; queue links remain usable */
      })

    return () => {
      cancelled = true
      try {
        playerRef.current?.destroy()
      } catch {
        /* noop */
      }
      playerRef.current = null
      if (frameRef.current) frameRef.current.replaceChildren()
    }
    // Create once for the lifetime of the card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <div ref={frameRef} className="player-frame" />
}
