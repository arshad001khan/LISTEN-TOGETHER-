export default function ParticipantsPanel({ members, currentUserId, callPeerIds = [] }) {
  const inCall = new Set(callPeerIds)
  return (
    <section className="card members-card">
      <h2>Listeners · {members.length}</h2>
      <ul className="member-list">
        {members.map((member) => {
          const isHost = member.role === 'host'
          const isYou = member.user_id === currentUserId
          const onCall = inCall.has(member.user_id)
          return (
            <li key={member.id} className="member-item">
              <span className="member-avatar" aria-hidden="true">
                {(member.display_name || '?').trim().charAt(0).toUpperCase()}
              </span>
              <span className="member-name">{member.display_name}</span>
              {onCall && <span className="call-badge" title="In voice call">🎙</span>}
              {isHost && <span className="host-badge">Host</span>}
              {isYou && <span className="you-badge">you</span>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
