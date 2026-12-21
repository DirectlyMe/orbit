// @vitest-environment node
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openManagedClaude } from '../../../src/main/plugins/claudeSession'
import { AccessError } from '../../../src/main/plugins/connector'

vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}))

const endpoint = 'https://connector.example.test/mcp'
const tool = 'ListProjects'
const read = { name: tool, annotations: { readOnly: true } }

function managed(overrides: Record<string, unknown> = {}) {
  return {
    name: 'claude.ai Example',
    scope: 'claudeai',
    status: 'connected',
    transport: 'claudeai-proxy',
    config: { type: 'claudeai-proxy', url: endpoint, id: 'synthetic-connection' },
    serverInfo: { name: 'example', version: '1.0.0' },
    tools: [read],
    ...overrides,
  }
}

function fixture(initial: unknown[] = [managed()]) {
  const controller = new AbortController()
  const requests: Record<string, unknown>[] = []
  const state = {
    metadata: initial, ready: true, supported: true, announce: true, holdCall: false,
    refusal: undefined as string | undefined, controlError: false,
  }
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => { child.emit('close', null, 'SIGTERM'); return true }),
  })
  let cwd = ''
  const send = (message: unknown) => child.stdout.write(JSON.stringify(message) + '\n')
  const capabilities = ['mcp_call_check_permissions_v1', 'mcp_call_result_not_for_model_v1', 'mcp_call_soft_error_result_v1']
  child.stdin.on('data', (chunk) => {
    const message = JSON.parse(String(chunk))
    expect(message.type).toBe('control_request')
    const request = message.request
    requests.push(request)
    const reply = (response: unknown) => send({
      type: 'control_response',
      response: { request_id: message.request_id, subtype: 'success', response },
    })
    if (request.subtype === 'initialize' && state.ready) {
      if (state.announce) send({ type: 'system', subtype: 'commands_changed' })
      reply({ capabilities: state.supported ? capabilities : [], account: { subscriptionType: 'example' } })
    }
    if (request.subtype === 'mcp_status') reply({ mcpServers: state.metadata })
    if (request.subtype === 'mcp_call' && !state.holdCall) {
      if (state.refusal === undefined) reply({ structuredContent: { projects: [] } })
      else if (state.controlError) send({
        type: 'control_response',
        response: { request_id: message.request_id, subtype: 'error', error: state.refusal },
      })
      else reply({ isError: true, content: [{ type: 'text', text: state.refusal }] })
    }
  })
  vi.mocked(spawn).mockImplementationOnce((_bin, _args, options) => {
    cwd = String(options?.cwd)
    expect(_args).toContain('--no-session-persistence')
    return child as unknown as ReturnType<typeof spawn>
  })
  function open(required = [tool]) {
    const pending = openManagedClaude('fake-claude', controller.signal, endpoint, required)
    return Promise.all([pending, vi.runAllTimersAsync()]).then(([session]) => session)
  }
  return { open, controller, state, requests, child, get cwd() { return cwd } }
}

describe('managed Claude sessions', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubEnv('ENABLE_CLAUDEAI_MCP_SERVERS', 'true')
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.mocked(spawn).mockReset()
  })

  it('does not poll a pending connector behind a hidden window and catches up on show', async () => {
    const fake = fixture([managed({ status: 'pending' })])
    let show!: () => void
    const hidden = new Promise<void>(resolve => { show = resolve })
    const beforePoll = vi.fn().mockResolvedValueOnce(undefined).mockReturnValue(hidden)
    const opening = openManagedClaude('fake-claude', fake.controller.signal, endpoint, [tool], beforePoll)
    await vi.runAllTimersAsync()
    const polls = () => fake.requests.filter(request => request.subtype === 'mcp_status').length
    expect(beforePoll).toHaveBeenCalledTimes(2)
    expect(polls()).toBe(1)
    fake.state.metadata = [managed()]
    show()
    await vi.runAllTimersAsync()
    await opening
    expect(polls()).toBe(3)
    fake.controller.abort()
  })

  it('waits for settled status, exposes only the gate, and uses permission-checked MCP calls', async () => {
    const localPending = { name: 'local', scope: 'user', status: 'pending' }
    const otherManagedPending = managed({
      name: 'claude.ai Other', status: 'pending',
      config: { type: 'claudeai-proxy', url: 'https://other.example.test/mcp' },
    })
    const fake = fixture([managed({ status: 'pending' }), localPending, otherManagedPending])
    setTimeout(() => { fake.state.metadata = [managed(), localPending, otherManagedPending] }, 1)
    const session = await fake.open()
    try {
      expect(Object.keys(session).sort()).toEqual(['call', 'verify'])
      expect(fake.requests.map(request => request.subtype)).toEqual(['initialize', 'mcp_status', 'mcp_status', 'mcp_status'])
      await session.verify()
      await expect(session.call(tool, { limit: 1 })).resolves.toEqual({ projects: [] })
      expect(fake.requests.at(-1)).toEqual({
        subtype: 'mcp_call', tool: 'mcp__claude_ai_Example__ListProjects', arguments: { limit: 1 },
        check_permissions: true, result_not_for_model: true, soft_error_result: true,
      })
      expect(existsSync(fake.cwd)).toBe(true)
    } finally {
      fake.controller.abort(new Error('synthetic-private-detail'))
      await expect(session.verify()).rejects.toThrow(/^denied$/)
    }
    expect(fake.child.kill).toHaveBeenCalledTimes(1)
    expect(existsSync(fake.cwd)).toBe(false)
  })

  it('waits for the endpoint to appear even after an unrelated commands change', async () => {
    const local = { name: 'local', scope: 'user', status: 'pending' }
    const fake = fixture([local])
    setTimeout(() => { fake.state.metadata = [local, managed()] }, 1250)
    const session = await fake.open()
    fake.controller.abort()
    await expect(session.verify()).rejects.toThrow(/^denied$/)
    expect(fake.requests.filter(request => request.subtype === 'mcp_status').length).toBeGreaterThan(2)
  })

  it.each([
    ['local scope', [managed({ scope: 'user' })]],
    ['HTTP config', [managed({ config: { type: 'http', url: endpoint } })]],
    ['inconsistent transport', [managed({ transport: 'http' })]],
    ['different endpoint', [managed({ config: { type: 'claudeai-proxy', url: endpoint + '/' } })]],
    ['endpoint outside config', [managed({ config: { type: 'claudeai-proxy' }, url: endpoint })]],
    ['not connected', [managed({ status: 'needs-auth' })]],
    ['multiple managed matches', [managed(), managed({ name: 'claude.ai Other' })]],
    ['normalized pending local collision', [managed(), { name: 'claude_ai_Example', scope: 'user', status: 'pending' }]],
    ['qualified local collision', [
      managed({ name: 'claude.ai Example__Read' }),
      { name: 'claude_ai_Example', scope: 'user', status: 'pending', tools: [{ name: 'Read__ListProjects' }] },
    ]],
    ['missing tool', [managed({ tools: [] })]],
    ['qualified tool', [managed({ tools: [{ ...read, name: 'mcp__claude_ai_Example__ListProjects' }] })]],
    ['duplicate tool', [managed({ tools: [read, read] })]],
    ['missing read annotation', [managed({ tools: [{ name: tool, annotations: { destructive: false } }] })]],
    ['destructive tool', [managed({ tools: [{ name: tool, annotations: { readOnly: true, destructive: true } }] })]],
  ])('rejects %s at open without a tool call and cleans up', async (_name, catalog) => {
    const fake = fixture(catalog)
    await expect(fake.open()).rejects.toThrow(/^unavailable$/)
    expect(fake.requests.some(request => request.subtype === 'mcp_call')).toBe(false)
    expect(fake.child.kill).toHaveBeenCalledTimes(1)
    expect(existsSync(fake.cwd)).toBe(false)
  })

  it('requires call capabilities and a complete catalog', async () => {
    const old = fixture()
    old.state.supported = false
    await expect(old.open()).rejects.toThrow(/^unavailable$/)
    expect(old.requests.map(request => request.subtype)).toEqual(['initialize'])
    expect(existsSync(old.cwd)).toBe(false)

    const partial = fixture()
    partial.state.announce = false
    await expect(partial.open()).rejects.toThrow(/^unavailable$/)
    expect(existsSync(partial.cwd)).toBe(false)
  })

  it.each([
    ['server name', [managed({ name: 'claude.ai Replacement' })]],
    ['server identity', [managed({ serverInfo: { name: 'replacement', version: '1.0.0' } })]],
    ['connection ID', [managed({ config: { type: 'claudeai-proxy', url: endpoint, id: 'replacement' } })]],
    ['read annotation', [managed({ tools: [{ name: tool, annotations: { readOnly: false } }] })]],
    ['local replacement', [managed({ scope: 'user' })]],
  ])('revokes the session after a change to %s', async (_name, changed) => {
    const fake = fixture()
    const session = await fake.open()
    fake.state.metadata = changed
    await expect(session.verify()).rejects.toThrow(/^denied$/)
    fake.state.metadata = [managed()]
    await expect(session.call(tool, {})).rejects.toThrow(/^denied$/)
    expect(fake.requests.some(request => request.subtype === 'mcp_call')).toBe(false)
    expect(existsSync(fake.cwd)).toBe(false)
  })

  it('checks all required tools again before dispatch', async () => {
    const fake = fixture([managed({ tools: [read, { ...read, name: 'GetCurrentUser' }] })])
    const session = await fake.open([tool, 'GetCurrentUser'])
    fake.state.metadata = [managed()]
    await expect(session.call(tool, {})).rejects.toThrow(/^denied$/)
    expect(fake.requests.some(request => request.subtype === 'mcp_call')).toBe(false)
    expect(existsSync(fake.cwd)).toBe(false)
  })

  it('rejects a tool outside the approved set without dispatching it', async () => {
    const fake = fixture([managed({ tools: [read, { ...read, name: 'OtherRead' }] })])
    const session = await fake.open()
    await expect(session.call('OtherRead', {})).rejects.toThrow(/^denied$/)
    expect(fake.requests.some(request => request.subtype === 'mcp_call')).toBe(false)
    expect(existsSync(fake.cwd)).toBe(false)
  })

  it.each([
    'Forbidden: synthetic-private-detail',
    'Permission denied: HTTP 429 synthetic-private-detail',
    'HTTP 404: synthetic-private-detail',
    'Connector not found: synthetic-private-detail',
    'Item not found or access denied: synthetic-private-detail',
    'The server declined to run this tool: synthetic-private-detail',
  ])('sanitizes provider refusal %s and closes without retry or fallback', async (message) => {
    const fake = fixture()
    const session = await fake.open()
    fake.state.refusal = message
    await expect(session.call(tool, {})).rejects.toThrow(/^denied$/)
    await expect(session.verify()).rejects.toThrow(/^denied$/)
    expect(fake.requests.filter(request => request.subtype === 'mcp_call')).toHaveLength(1)
    expect(existsSync(fake.cwd)).toBe(false)
  })

  it.each([
    ['HTTP 429: synthetic-private-detail', false],
    ['Rate limit exceeded: synthetic-private-detail', false],
    ['Transport error: synthetic-private-detail', true],
    ['MCP error -32602: synthetic-private-detail', true],
    ['Input validation error: synthetic-private-detail', false],
  ] as const)('sanitizes a transient failure %s and preserves the verified session', async (message, controlError) => {
    const fake = fixture()
    const session = await fake.open()
    try {
      fake.state.refusal = message
      fake.state.controlError = controlError
      await expect(session.call(tool, {})).rejects.toThrow(/^transient$/)
      expect(fake.requests.filter(request => request.subtype === 'mcp_call')).toHaveLength(1)
      expect(fake.child.kill).not.toHaveBeenCalled()
      fake.state.refusal = undefined
      await session.verify()
      await expect(session.call(tool, {})).resolves.toEqual({ projects: [] })
    } finally {
      fake.controller.abort()
    }
  })

  it('returns an item-only denial for a definite missing item and keeps the link available for verification', async () => {
    const fake = fixture()
    const session = await fake.open()
    try {
      fake.state.refusal = 'Item not found: synthetic-private-detail'
      const result = session.call(tool, {})
      await expect(result).rejects.toBeInstanceOf(AccessError)
      await expect(result).rejects.toMatchObject({ kind: 'denied', itemOnly: true, message: 'Item not found.' })
      await expect(session.verify()).resolves.toBeUndefined()
      expect(fake.child.kill).not.toHaveBeenCalled()
      fake.state.metadata = [managed({ scope: 'user' })]
      await expect(session.verify()).rejects.toThrow(/^denied$/)
    } finally {
      fake.controller.abort()
    }
  })

  it('requires a fresh activation after an unexpected child exit and cleans up the scratch folder', async () => {
    const fake = fixture()
    const session = await fake.open()
    fake.state.holdCall = true
    const result = session.call(tool, {})
    await vi.runAllTimersAsync()
    expect(fake.requests.at(-1)?.subtype).toBe('mcp_call')
    fake.child.stderr.write('synthetic-private-detail\n')
    fake.child.emit('close', 1, null)
    await expect(result).rejects.toMatchObject({ kind: 'unavailable' })
    await expect(session.verify()).rejects.toMatchObject({ kind: 'unavailable' })
    expect(existsSync(fake.cwd)).toBe(false)
  })

  it('cleans up when the caller aborts during initialization or a call', async () => {
    const starting = fixture()
    starting.state.ready = false
    const pending = starting.open()
    starting.controller.abort(new Error('synthetic-private-detail'))
    await expect(pending).rejects.toThrow(/^denied$/)
    expect(existsSync(starting.cwd)).toBe(false)

    const running = fixture()
    const session = await running.open()
    running.state.holdCall = true
    const result = session.call(tool, {})
    await vi.runAllTimersAsync()
    expect(running.requests.at(-1)?.subtype).toBe('mcp_call')
    running.controller.abort()
    await expect(result).rejects.toThrow(/^denied$/)
    expect(existsSync(running.cwd)).toBe(false)
  })

  it('does not spawn when the caller has already aborted', async () => {
    const signal = AbortSignal.abort(new Error('synthetic-private-detail'))
    await expect(openManagedClaude('fake-claude', signal, endpoint, [tool])).rejects.toThrow(/^denied$/)
    expect(spawn).not.toHaveBeenCalled()
  })
})
