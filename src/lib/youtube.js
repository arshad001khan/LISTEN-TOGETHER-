// YouTube helpers: parse video IDs, fetch metadata via the Data API,
// and load the IFrame Player API.

export function parseYouTubeId(input) {
  if (!input) return null
  const value = String(input).trim()

  // Bare 11-character video ID.
  if (/^[a-zA-Z0-9_-]{11}$/.test(value)) return value

  try {
    const url = new URL(value)
    const host = url.hostname.replace(/^www\./, '')

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0]
      if (id && /^[\w-]{11}$/.test(id)) return id
    }

    if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      const v = url.searchParams.get('v')
      if (v && /^[\w-]{11}$/.test(v)) return v

      const shorts = url.pathname.match(/\/shorts\/([\w-]{11})/)
      if (shorts) return shorts[1]

      const embed = url.pathname.match(/\/embed\/([\w-]{11})/)
      if (embed) return embed[1]

      const live = url.pathname.match(/\/live\/([\w-]{11})/)
      if (live) return live[1]
    }
  } catch {
    // Not a URL — fall through to a loose match.
  }

  const loose = value.match(/([\w-]{11})/)
  return loose ? loose[1] : null
}

export function youtubeThumbnail(videoId) {
  return `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`
}

// Returns { title, channelTitle, thumbnail } or null when no key / failure.
export async function fetchVideoMeta(videoId) {
  const key = import.meta.env.VITE_YOUTUBE_API_KEY
  if (!key || !videoId) return null

  try {
    const res = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(
        videoId,
      )}&key=${encodeURIComponent(key)}`,
    )
    if (!res.ok) return null
    const json = await res.json()
    const snippet = json.items?.[0]?.snippet
    if (!snippet) return null
    return {
      title: snippet.title,
      channelTitle: snippet.channelTitle,
      thumbnail:
        snippet.thumbnails?.medium?.url ||
        snippet.thumbnails?.default?.url ||
        youtubeThumbnail(videoId),
    }
  } catch {
    return null
  }
}

let iframeApiPromise = null

// Loads https://www.youtube.com/iframe_api exactly once.
export function loadYouTubeAPI() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'))
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT)
  if (iframeApiPromise) return iframeApiPromise

  iframeApiPromise = new Promise((resolve) => {
    const previous = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previous === 'function') previous()
      resolve(window.YT)
    }
    const tag = document.createElement('script')
    tag.src = 'https://www.youtube.com/iframe_api'
    tag.async = true
    document.head.appendChild(tag)
  })

  return iframeApiPromise
}
