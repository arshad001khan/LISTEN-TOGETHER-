const LABELS = {
  checking: { text: 'Connecting to Supabase…', cls: 'badge badge-checking' },
  ready: { text: 'Supabase connected · hardened', cls: 'badge badge-ok' },
  schema: { text: 'Connected · database setup needed', cls: 'badge badge-warn' },
  migrate: { text: 'Connected · apply migrations 002–004', cls: 'badge badge-warn' },
  offline: { text: 'Cannot reach Supabase', cls: 'badge badge-err' },
}

export default function ConnectionBadge({ conn, onRetry }) {
  let key = 'checking'
  if (conn) {
    if (!conn.connected) key = 'offline'
    else if (!conn.schema) key = 'schema'
    else if (conn.hardened === false) key = 'migrate'
    else key = 'ready'
  }
  const { text, cls } = LABELS[key]

  return (
    <button
      type="button"
      className={`${cls} badge-button`}
      onClick={onRetry}
      title="Click to re-check the connection"
    >
      <span className="badge-dot" aria-hidden="true" />
      {text}
      {key !== 'checking' && <span className="badge-retry">↻</span>}
    </button>
  )
}
