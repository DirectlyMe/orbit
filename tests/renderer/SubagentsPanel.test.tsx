import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Subagent } from '../../src/shared/subagents'
import type { SessionRef, ThreadItem } from '../../src/shared/thread'
import type { BackgroundJob, OrbitBridge } from '../../src/shared/types'
import { SessionSubagents } from '../../src/renderer/thread/SubagentsPanel'

const SESSION: SessionRef = { type: 'outside', id: 'o1' }
const at = new Date().toISOString()
const agent = (id: string, name: string, status: Subagent['status'], extra: Partial<Subagent> = {}): Subagent => ({
  id, name, status, startedAt: at, lastActiveAt: at, step: null, workflowRunId: null, depth: 1, ...extra,
})

/** A bridge whose session has these subagents, each conversation its prompt and one answer. */
function bridgeWith(list: () => Subagent[]) {
  const page = vi.fn(async (_ref: SessionRef, id: string) => ({
    messages: [
      { kind: 'user', id: `${id}:p`, text: `Prompt of ${id}`, at: null },
      { kind: 'assistant', id: `${id}:a`, text: `Answer of ${id}`, at: null },
    ] satisfies ThreadItem[],
    earlier: null,
  }))
  const bridge = { openLink: vi.fn(), sessions: { subagents: vi.fn(async () => list()), subagentPage: page } } as unknown as OrbitBridge
  return { bridge, page }
}

/** The session's own view as the caller gives it: a composer, and a jobs row that opens its subagent when it can. */
const SessionView = (job: BackgroundJob) =>
  function View(openJob: ((job: BackgroundJob) => void) | undefined) {
    return (
      <div>
        <textarea aria-label="Reply" defaultValue="" />
        {openJob && (
          <button type="button" onClick={() => openJob(job)}>
            Open job
          </button>
        )}
      </div>
    )
  }

const JOB: BackgroundJob = { id: 'a1', kind: 'agent', name: 'Survey', startedAt: at, activity: null }

describe('SessionSubagents', () => {
  it('shows the session alone, with no panel, when it started no subagent', async () => {
    const { bridge } = bridgeWith(() => [])
    render(<SessionSubagents bridge={bridge} session={SESSION} sessionTitle="Fix login">{SessionView(JOB)}</SessionSubagents>)
    await vi.waitFor(() => expect(bridge.sessions.subagents).toHaveBeenCalled())
    expect(screen.queryByRole('complementary', { name: 'Subagents' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Reply' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open job' })).toBeNull()
  })

  it('lists working subagents, then finished ones folded; one opens read only, and Session returns with the composer as left', async () => {
    const { bridge } = bridgeWith(() => [
      agent('a1', 'Survey', 'working', { step: { tool: { name: 'Read', summary: 'src/a.ts' }, text: null } }),
      agent('a2', 'Check layout', 'finished'),
      agent('wf/a3', 'Plan step', 'finished', { workflowRunId: 'wf' }),
      agent('a4', 'Slow path', 'stopped'),
    ])
    render(<SessionSubagents bridge={bridge} session={SESSION} sessionTitle="Fix login">{SessionView(JOB)}</SessionSubagents>)
    const panel = await screen.findByRole('complementary', { name: 'Subagents' })
    expect(within(panel).getByText('Survey')).toBeInTheDocument()
    expect(within(panel).getByText('Read src/a.ts')).toBeInTheDocument()
    expect(within(panel).queryByText('Check layout')).toBeNull()
    // Search finds a row inside the folded group, a workflow's named by its run.
    fireEvent.change(within(panel).getByRole('searchbox'), { target: { value: 'plan' } })
    expect(within(panel).getByText('wf: Plan step')).toBeInTheDocument()
    fireEvent.change(within(panel).getByRole('searchbox'), { target: { value: '' } })

    fireEvent.change(screen.getByRole('textbox', { name: 'Reply' }), { target: { value: 'half typed' } })
    fireEvent.click(within(panel).getByText('Survey'))
    expect(await screen.findByText('Answer of a1')).toBeInTheDocument()
    expect(screen.getByText(/A subagent of Fix login\. It can't be answered from here\./)).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull()

    fireEvent.click(within(panel).getByRole('button', { name: /Session/ }))
    expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveValue('half typed')
    expect(screen.queryByText('Answer of a1')).toBeNull()
  })

  it("opens a running job's subagent from the session's jobs list", async () => {
    const { bridge, page } = bridgeWith(() => [agent('a1', 'Survey', 'working'), agent('a2', 'Check layout', 'finished')])
    render(<SessionSubagents bridge={bridge} session={SESSION} sessionTitle="Fix login">{SessionView(JOB)}</SessionSubagents>)
    fireEvent.click(await screen.findByRole('button', { name: 'Open job' }))
    expect(await screen.findByText('Answer of a1')).toBeInTheDocument()
    expect(page).toHaveBeenCalledWith(SESSION, 'a1', null)
  })

  it('moves a subagent to Finished when a later read says it ended, without reopening the view', async () => {
    let status: Subagent['status'] = 'working'
    const { bridge } = bridgeWith(() => [agent('a1', 'Survey', status), agent('a2', 'Check layout', 'finished')])
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(<SessionSubagents bridge={bridge} session={SESSION} sessionTitle="Fix login">{SessionView(JOB)}</SessionSubagents>)
      const panel = await screen.findByRole('complementary', { name: 'Subagents' })
      expect(within(panel).getByText('Working')).toBeInTheDocument()
      status = 'finished'
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => expect(within(panel).queryByText('Working')).toBeNull())
      expect(within(panel).getByText('Finished')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
