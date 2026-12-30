import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

if (!url || !publishableKey) {
  throw new Error(
    'Missing Supabase environment variables. Copy .env.example to .env and set ' +
      'VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
  )
}

export const SUPABASE_URL = url

export const PROJECT_REF = (() => {
  try {
    return new URL(url).hostname.split('.')[0]
  } catch {
    return ''
  }
})()

// Publishable (anon) key — safe to use in the browser. Data access is
// controlled by Row Level Security policies in supabase/schema.sql.
export const supabase = createClient(url, publishableKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  realtime: {
    params: { eventsPerSecond: 10 },
  },
})

export const DASHBOARD_SQL_URL = PROJECT_REF
  ? `https://supabase.com/dashboard/project/${PROJECT_REF}/sql/new`
  : 'https://supabase.com/dashboard'

export const DASHBOARD_AUTH_PROVIDERS_URL = PROJECT_REF
  ? `https://supabase.com/dashboard/project/${PROJECT_REF}/auth/providers`
  : 'https://supabase.com/dashboard'
