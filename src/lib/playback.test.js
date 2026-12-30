import { describe, expect, it } from 'vitest'
import {
  clamp,
  driftSeconds,
  expectedPosition,
  formatClock,
  isNewerState,
} from './playback'

describe('expectedPosition', () => {
  it('returns the stored position while paused', () => {
    const room = { is_playing: false, position_seconds: 42, playback_updated_at: new Date().toISOString() }
    expect(expectedPosition(room, 1234)).toBe(42)
  })

  it('advances by elapsed server time while playing', () => {
    const t = 1_000_000
    const room = { is_playing: true, position_seconds: 10, playback_updated_at: new Date(t).toISOString() }
    expect(expectedPosition(room, t + 5_000)).toBeCloseTo(15, 5)
  })

  it('does not produce negative positions', () => {
    const room = { is_playing: true, position_seconds: 0, playback_updated_at: new Date(Date.now() + 99999).toISOString() }
    expect(expectedPosition(room)).toBe(0)
  })

  it('falls back to the base position on a missing timestamp', () => {
    expect(expectedPosition({ is_playing: true, position_seconds: 7 })).toBe(7)
  })
})

describe('driftSeconds', () => {
  it('is player time minus expected time', () => {
    expect(driftSeconds(12, 10)).toBe(2)
    expect(driftSeconds(8, 10)).toBe(-2)
  })
  it('treats non-finite player time as zero drift', () => {
    expect(driftSeconds(Number.NaN, 10)).toBe(0)
  })
})

describe('formatClock', () => {
  it('formats seconds as m:ss', () => {
    expect(formatClock(0)).toBe('0:00')
    expect(formatClock(65)).toBe('1:05')
  })
  it('formats hours when needed', () => {
    expect(formatClock(3725)).toBe('1:02:05')
  })
})

describe('clamp', () => {
  it('clamps to range and handles garbage', () => {
    expect(clamp(5, 0, 3)).toBe(3)
    expect(clamp(-1, 0, 3)).toBe(0)
    expect(clamp('nope', 0, 9)).toBe(0)
  })
})

describe('isNewerState', () => {
  it('accepts higher versions and rejects lower ones', () => {
    expect(isNewerState({ playback_version: 6 }, 5, null)).toBe(true)
    expect(isNewerState({ playback_version: 3 }, 5, null)).toBe(false)
  })
  it('rejects a duplicate event id', () => {
    expect(
      isNewerState({ playback_version: 9, last_event_id: 'evt-1' }, 9, 'evt-1'),
    ).toBe(false)
  })
})
