import { DASHBOARD_AUTH_PROVIDERS_URL, DASHBOARD_SQL_URL } from './supabase'

// Turn Supabase/network errors into messages a human can act on.
export function humanizeError(err) {
  if (!err) return 'Something went wrong. Please try again.'

  const raw = err.message || String(err)
  const code = err.code || err.status || ''

  if (/Failed to fetch|NetworkError|load failed|network request failed/i.test(raw)) {
    return 'Cannot reach Supabase. Check your internet connection and the project URL in .env.'
  }

  if (
    code === 'anonymous_provider_disabled' ||
    /anonymous sign-?ins? (are )?disabled|Anonymous provider/i.test(raw)
  ) {
    return `Guest sign-in is disabled in Supabase. Enable "Anonymous sign-ins" here and retry: ${DASHBOARD_AUTH_PROVIDERS_URL}`
  }

  if (
    code === 'PGRST205' ||
    /Could not find the table|relation "[^"]*" does not exist|schema cache/i.test(raw)
  ) {
    return `Database tables are missing. Open the SQL editor, paste supabase/schema.sql and run it: ${DASHBOARD_SQL_URL}`
  }

  if (code === '42501' || /permission denied|row-level security|RLS policy|new row violates/i.test(raw)) {
    return 'Permission denied by database security (RLS). Make sure schema.sql was run and that you have joined this room.'
  }

  if (/invalid api key|JWT|invalid.*token/i.test(raw)) {
    return 'Supabase key was rejected. Use the publishable key (sb_publishable_…) in VITE_SUPABASE_PUBLISHABLE_KEY, not the secret key.'
  }

  if (code === '23505' || /duplicate key/i.test(raw)) {
    return 'That room code is already taken — please try again.'
  }

  return raw
}
