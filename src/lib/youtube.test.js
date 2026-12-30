import { describe, expect, it } from 'vitest'
import { parseYouTubeId } from './youtube'

describe('parseYouTubeId', () => {
  const cases = [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/abc123_-XYZ', 'abc123_-XYZ'],
    ['https://music.youtube.com/watch?v=abcdefghijk&list=RD', 'abcdefghijk'],
    ['dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/abcdefghijk', 'abcdefghijk'],
    ['not a link', null],
  ]

  for (const [input, expected] of cases) {
    it(`parses ${input.slice(0, 48)}`, () => {
      expect(parseYouTubeId(input)).toBe(expected)
    })
  }
})
