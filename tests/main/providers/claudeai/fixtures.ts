/**
 * claude.ai's Claude Projects answers as recorded on 2026-12-16 (Claude Code 2.1.345), cut to a few entries, with every
 * name, id and text replaced. Fields Orbit does not read are kept in part, so a test sees them being dropped.
 */
export const PROJECTS = {
  data: [
    {
      id: 'chan_live1',
      name: 'Launch site',
      topic: 'Ship the new site',
      visibility: 'private',
      archived_at: null,
      last_activity_at: '2026-12-16T20:25:04.188191Z',
      has_unread: true,
      overview_session_id: 'cse_coord1',
      channel_session_id: 'cse_coord1',
      thread_count: '0',
      members: [],
      membership: { role: 'owner' },
    },
    {
      id: 'chan_old',
      name: 'Old idea',
      topic: '',
      visibility: 'private',
      archived_at: '2026-11-02T10:00:00Z',
      last_activity_at: '2026-11-01T10:00:00Z',
      has_unread: false,
      overview_session_id: 'cse_coord2',
      thread_count: '0',
    },
  ],
  offered_runtimes: [],
}

const thread = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  channel_id: 'chan_live1',
  body: `Opening message of ${id}\nwith a second line that is never kept`,
  thread_preview: `Preview of ${id}`,
  thread_status: status,
  reply_count: '4',
  last_reply_at: '2026-12-16T19:00:00Z',
  created_at: '2026-12-16T18:00:00Z',
  has_unread: false,
  thread_any_session_working: false,
  bound_sessions: [{ id: `cse_${id}`, title: `Session title of ${id}`, status: 'active', status_bucket: 'blocked', steps_completed: '1', steps_total: '3' }],
  reactions: [],
  ...extra,
})

export const THREADS = {
  sections: [
    { status: 'needs_input', count: '1', data: [thread('cmsg_a', 'needs_input', { has_unread: true })] },
    { status: 'failed', count: '0', data: [] },
    { status: 'working', count: '1', data: [thread('cmsg_b', 'working', { thread_any_session_working: true, bound_sessions: [] })] },
    { status: 'idle', count: '1', data: [thread('cmsg_c', 'idle')] },
    { status: 'resolved', count: '0', data: [] },
    { status: 'archived', count: '1', data: [thread('cmsg_d', 'archived')] },
  ],
  truncated: false,
}
