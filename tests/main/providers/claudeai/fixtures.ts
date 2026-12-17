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

const message = (id: string, at: string, extra: Record<string, unknown>) => ({
  id,
  channel_id: 'chan_live1',
  created_at: at,
  attachments: [],
  attached_outputs: [],
  cards: [],
  open_decisions: [],
  reactions: [],
  in_timeline: true,
  seq: '0',
  ...extra,
})

/**
 * A thread read with `newest_first=true` (recorded 2026-12-16): the thread's opening message, then its newest replies
 * oldest first, with claude.ai's notices among them and a cursor for the replies before.
 */
export const THREAD_PAGE = {
  data: [
    message('cmsg_root', '2026-12-16T19:46:48.696962Z', { author_account_id: 'user_1', body: 'Start on the tickets', attachments: [{ filename: 'notes.pdf' }] }),
    message('cmsg_n1', '2026-12-16T22:35:46.000000Z', { author_session_id: 'cse_t', server_notice: true, body: '{"kind":"status","text":"Checklist"}' }),
    message('cmsg_r1', '2026-12-16T22:35:49.000000Z', {
      author_session_id: 'cse_t',
      body: 'PR 3 is up for review.',
      attached_outputs: [
        { kind: 'link', filename: 'PR 3: Show projects', href: 'https://github.com/example/repo/pull/3' },
        { kind: 'file', filename: 'board.png', href: '', path: 'board.png' },
        { kind: 'file', filename: 'report.pdf', href: 'https://claude.ai/files/report.pdf' },
        { kind: 'link', filename: 'Bad link', href: 'javascript:alert(1)' },
      ],
    }),
    message('cmsg_r2', '2026-12-16T22:38:27.000000Z', { author_account_id: 'user_1', body: 'Thanks, keep going' }),
    message('cmsg_empty', '2026-12-16T22:39:00.000000Z', { author_session_id: 'cse_t', body: '   ' }),
  ],
  earlier_turns: [],
  linked_sessions: [],
  next_cursor: '1797460546058063.22e7c06e',
}

/** A project's chat timeline (recorded 2026-12-16): newest first, its last page without a cursor. */
export const TIMELINE_PAGE = {
  data: [
    message('cmsg_t2', '2026-12-16T19:48:11.322527Z', { author_agent_id: 'cagt_1', author_session_id: 'cse_coord1', body: 'Here is the plan.' }),
    message('cmsg_t1', '2026-12-16T19:46:48.696962Z', { author_account_id: 'user_1', body: 'Plan the work', has_thread: true }),
  ],
  linked_sessions: [],
}

/** `POST /v1/code/channels/{id}/messages`'s answer, as recorded 2026-12-17 (ids replaced): a new top-level message. */
export const SENT = {
  message_id: 'cmsg_sent1',
  thread_root_id: 'cmsg_sent1',
  created_at: '2026-12-17T19:20:01.482913Z',
  seq: '57',
  deduplicated: false,
  attestation_feedback: null,
}

/** claude.ai's error answer, as recorded 2026-12-17, with the refusal `reason` it names. */
export const refusal = (reason: string) => ({
  type: 'error',
  error: { type: 'invalid_request_error', message: `Refused: ${reason}`, reason },
  request_id: 'req_011CXample',
})

/**
 * The answer to a reply sent with `reply_to_message_id`, as recorded 2026-12-17 (ids replaced): it landed in the thread
 * of its root message, which its answer names as thread_root_id.
 */
export const REPLY = {
  message_id: 'cmsg_reply1',
  thread_root_id: 'cmsg_sent1',
  created_at: '2026-12-17T20:21:40.117530Z',
  seq: '61',
  deduplicated: false,
  attestation_feedback: null,
}

/**
 * `PATCH /v1/code/channels/{id}/threads/{id}` answered `{resolved: true}`, as claude.ai answered it on 2026-12-17: the
 * thread's root row, now with `resolved_at`, and the notice its own app shows with Undo.
 */
export const RESOLVED = {
  message: { ...thread('cmsg_c', 'resolved'), resolved_at: '2026-12-17T21:02:11.000000Z' },
  undo_notice: { text: 'Thread resolved', undo_label: 'Undo', undone_text: 'Thread reopened' },
}

/** `GET /v1/sessions/{id}` as recorded on 2026-12-17, cut to the fields around the model and effort, ids replaced. */
export const SESSION = {
  id: 'session_coord1',
  configured_model: 'claude-opus-5-5[1m]',
  session_status: 'idle',
  session_context: { model: 'claude-sonnet-5-5', effort_level: 'low', cwd: '', allowed_tools: [] },
  external_metadata: { last_served_model: 'claude-opus-5-5', permission_mode: 'auto' },
}
