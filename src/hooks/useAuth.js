import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'

// Tracks the current Supabase session and can silently create an
// anonymous guest session (requires "Anonymous sign-ins" enabled).
export function useAuth() {
  const [session, setSession] = useState(null)
  const [authReady, setAuthReady] = useState(false)
  const [authError, setAuthError] = useState(null)
  const guestPromiseRef = useRef(null)

  useEffect(() => {
    let active = true

    supabase.auth.getSession().then(({ data }) => {
      if (active) {
        setSession(data.session)
        setAuthReady(true)
      }
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (active) setSession(nextSession)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  const ensureGuest = useCallback((displayName) => {
    // De-duplicate concurrent calls so we don't create multiple guest users.
    if (!guestPromiseRef.current) {
      setAuthError(null)

      guestPromiseRef.current = (async () => {
        const {
          data: { session: existing },
        } = await supabase.auth.getSession()
        if (existing) {
          setAuthError(null)
          return existing
        }

        const { data, error } = await supabase.auth.signInAnonymously({
          options: {
            data: { display_name: (displayName || 'Music fan').slice(0, 40) },
          },
        })

        if (error) {
          setAuthError(error)
          throw error
        }

        setAuthError(null)
        return data.session
      })()

      // Allow a later retry if the first attempt fails.
      guestPromiseRef.current.catch(() => {
        guestPromiseRef.current = null
      })
    }

    return guestPromiseRef.current
  }, [])

  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
    guestPromiseRef.current = null
    setAuthError(null)
    setSession(null)
  }, [])

  return {
    session,
    userId: session?.user?.id ?? null,
    isAnonymous: session?.user?.is_anonymous ?? false,
    authReady,
    authError,
    ensureGuest,
    signOut,
  }
}
