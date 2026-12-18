// @vitest-environment node
import { generateKeyPairSync, verify } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'
import type { connect } from 'node:http2'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MobileAlerts } from '../../../src/main/mobile/alerts'
import { applePush } from '../../../src/main/mobile/apns'
import type { mobileSummary } from '../../../src/main/mobile/home'
import { pilot } from './host'

it('sends transitions only to the paired Home phone, resolves opaque links and stops on disable', async () => {
  const h = await pilot()
  onTestFinished(h.dispose)
  let allowed = false
  const cards: ReturnType<typeof mobileSummary> = [{ session: 'private', state: 'needsYou' }]
  const push = vi.fn(async (_token: string, _kind: string, _payload: object) => 200)
  const alerts = new MobileAlerts({ ...h.deps, claude: { currentRequest: () => undefined }, interactive: () => allowed }, 'paired', push, () => cards)
  onTestFinished(() => alerts.stop())
  const subscribe = { action: 'subscribe', text: JSON.stringify({ device: 'ab'.repeat(32), activity: 'cd'.repeat(32) }) }
  expect(alerts.request('paired', subscribe).status).toBe('denied')
  allowed = true
  expect(alerts.request('other', subscribe).status).toBe('denied')
  expect(alerts.request('paired', { ...subscribe, text: '{"device":"bad/token"}' }).status).toBe('invalid')
  vi.useFakeTimers()
  try {
    expect(alerts.request('paired', subscribe).status).toBe('ok')
    expect(push).not.toHaveBeenCalled()
    const tick = () => vi.advanceTimersByTimeAsync(5000)
    cards[0].state = 'working'
    await tick()
    expect(push).toHaveBeenCalledTimes(1)
    expect(push.mock.calls[0][1]).toBe('liveactivity')
    for (const state of ['needsYou', 'working', 'idle', 'working', 'failed'] as const) {
      cards[0].state = state
      await tick()
      await tick()
    }
    const notices = push.mock.calls.filter(([, type]) => type === 'alert')
    expect(notices).toHaveLength(3)
    expect(JSON.stringify(push.mock.calls)).not.toContain('private')
    const session = (notices[0][2] as { orbit: string }).orbit
    const open = { action: 'summary', session }
    expect(alerts.request('other', open)).toEqual({ status: 'denied' })
    expect(alerts.request('paired', open)).toMatchObject({ session: 'private' })
    cards.splice(0)
    expect(alerts.request('paired', open)).toMatchObject({ session: undefined })
    allowed = false
    push.mockClear()
    await tick()
    expect(push).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    alerts.stop()
    vi.useRealTimers()
  }
})

it('signs sandbox notifications and Live Activity updates without a real device or provider key', async () => {
  const h = await pilot()
  onTestFinished(h.dispose)
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const path = join(h.root, 'test.p8')
  writeFileSync(path, privateKey.export({ format: 'pem', type: 'pkcs8' }))
  const request = vi.fn((_headers: Record<string, string>) => {
    const stream = new EventEmitter()
    return Object.assign(stream, { end: () => stream.emit('response', { ':status': 200 }) })
  })
  const dial = vi.fn(() => Object.assign(new EventEmitter(), { request, destroy: vi.fn() }))
  expect(applePush({})).toBeUndefined()
  const send = applePush({ ORBIT_APNS_KEY: path, ORBIT_APNS_KEY_ID: 'test', ORBIT_APNS_TEAM: 'test', ORBIT_APNS_ENV: 'development' }, dial as unknown as typeof connect)!
  expect(await send('token', 'alert', {})).toBe(200)
  expect(await send('activity', 'liveactivity', {})).toBe(200)
  expect(dial).toHaveBeenCalledWith('https://api.sandbox.push.apple.com')
  const [first, second] = request.mock.calls.map(([headers]) => headers)
  expect(first['apns-topic']).toBe('com.jinkxed.orbit.mobile.pilot')
  expect(second['apns-topic']).toBe(first['apns-topic'] + '.push-type.liveactivity')
  expect(second.authorization).toBe(first.authorization)
  const [header, claims, signature] = first.authorization.slice(7).split('.')
  expect(verify('sha256', Buffer.from(header + '.' + claims), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true)
})

it('reports invalid tokens separately and restores background sampling on registration', async () => {
  const h = await pilot()
  onTestFinished(h.dispose)
  const cards: ReturnType<typeof mobileSummary> = [{ session: 'card', state: 'working' }]
  const push = vi.fn(async (_token: string, kind: string): Promise<number> => kind === 'alert' ? 410 : 200)
  const alerts = new MobileAlerts({ ...h.deps, claude: { currentRequest: () => undefined }, interactive: () => true }, 'peer', push, () => cards)
  const subscribe = { action: 'subscribe', text: JSON.stringify({ device: 'ab'.repeat(32), activity: 'cd'.repeat(32) }) }
  const summary = () => {
    const response = alerts.request('peer', { action: 'summary' })
    if (!('explore' in response) || !response.explore) throw new Error('Missing activity summary')
    return JSON.parse(response.explore)
  }
  vi.useFakeTimers()
  try {
    alerts.request('peer', subscribe)
    cards[0].state = 'idle'
    await vi.advanceTimersByTimeAsync(5000)
    expect(summary()).toMatchObject({ failedPush: true, rejectedDevice: true, rejectedActivity: false, registeredDevice: false, registeredActivity: true, completed: 1 })
    push.mockResolvedValue(400)
    cards[0].state = 'working'
    await vi.advanceTimersByTimeAsync(5000)
    expect(summary()).toMatchObject({ registeredDevice: false, registeredActivity: false })
    expect(vi.getTimerCount()).toBe(0)
    expect(summary()).toMatchObject({ rejectedDevice: true, rejectedActivity: true })
    expect(alerts.request('peer', subscribe)).toEqual({ status: 'invalid' })
    alerts.request('peer', { action: 'subscribe', text: JSON.stringify({ device: '01'.repeat(32), activity: '02'.repeat(32) }) })
    expect(summary()).toMatchObject({ registeredDevice: true, registeredActivity: true, rejectedDevice: false, rejectedActivity: false })
    alerts.request('peer', { action: 'unsubscribe' })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    alerts.stop()
    vi.useRealTimers()
  }
})
