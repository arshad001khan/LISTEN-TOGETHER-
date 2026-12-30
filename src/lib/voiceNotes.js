import { supabase } from './supabase'

export const VOICE_BUCKET = 'room-voice-notes'
export const MAX_VOICE_SECONDS = 120
export const MAX_VOICE_BYTES = 10 * 1024 * 1024 // 10 MB (matches bucket limit)

export function isVoiceRecordingSupported() {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  )
}

// Pick a recorder mimeType the browser actually supports.
export function pickRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg',
    'audio/mp4',
  ]
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || ''
}

export function extensionForMime(mime = '') {
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return 'm4a'
  if (mime.includes('ogg')) return 'ogg'
  if (mime.includes('wav')) return 'wav'
  return 'webm'
}

export function voicePath(roomId, noteId, ext) {
  return `${roomId}/${noteId}.${ext}`
}

export async function uploadVoiceNote({ roomId, noteId, blob, ext, contentType }) {
  const path = voicePath(roomId, noteId, ext)
  const { error } = await supabase.storage
    .from(VOICE_BUCKET)
    .upload(path, blob, { contentType: contentType || blob.type || 'audio/webm', upsert: false })
  if (error) throw error
  return path
}

// Downloads through the user's JWT + storage RLS, then creates a local object URL.
export async function fetchVoiceNoteUrl(path) {
  const { data, error } = await supabase.storage.from(VOICE_BUCKET).download(path)
  if (error) throw error
  return URL.createObjectURL(data)
}

export async function deleteVoiceNoteFile(path) {
  if (!path) return
  const { error } = await supabase.storage.from(VOICE_BUCKET).remove([path])
  if (error) throw error
}
