import { createHash } from 'node:crypto'
import { applePush, type Push } from './apns'
import { mobileSummary } from './home'
import type { MobileDeps } from './run'

type Cards = ReturnType<typeof mobileSummary>
type Tokens = { device?: string; activity?: string }
const message = { needsYou: 'A session needs your input.', failed: 'A session stopped unexpectedly.', idle: 'A session finished.' }
const valid = (token: unknown) => typeof token === 'string' && /^(?:[a-f0-9]{2}){16,256}$/.test(token)

// Registration lives only for this Home connection. Neither card titles nor
// raw run IDs, paths, prompts or commands go through the notification service.
export class MobileAlerts {
  private timer?: NodeJS.Timeout
  private tokens?: Tokens
  private rejected: Tokens = {}
  private previous = new Map<string, string>()
  private completed = new Set<string>()
  private lastLive = ''
  private refreshed = 0
  private failed = false
  private readonly push?: Push

  constructor(private deps: MobileDeps, private peer: string, push = applePush(), private read = () => mobileSummary(deps)) {
    this.push = push
  }

  stop() {
    clearInterval(this.timer)
    this.tokens = undefined
    this.rejected = {}
    this.previous.clear()
    this.completed.clear()
    this.lastLive = ''
    this.failed = false
  }

  private link(session: string) {
    return createHash('sha256').update(JSON.stringify([this.peer, session])).digest('hex')
  }

  request(peer: string, req: { action: string; text?: string; session?: string }) {
    if (peer !== this.peer) return { status: 'denied' }
    if (req.action === 'unsubscribe') {
      this.stop()
      return { status: 'ok' }
    }
    const available = !!this.push && !!this.deps.interactive?.()
    if (req.action === 'subscribe') {
      if (!available || typeof req.text !== 'string' || req.text.length > 1200) return { status: 'denied' }
      let tokens: Tokens
      try { tokens = JSON.parse(req.text) } catch { return { status: 'invalid' } }
      if (!tokens || !(tokens.device || tokens.activity) ||
          (tokens.device !== undefined && !valid(tokens.device)) ||
          (tokens.activity !== undefined && !valid(tokens.activity))) return { status: 'invalid' }
      if ((tokens.device && tokens.device === this.rejected.device) ||
          (tokens.activity && tokens.activity === this.rejected.activity)) return { status: 'invalid' }
      this.stop()
      this.tokens = tokens
      this.sample(this.read(), false)
      this.timer = setInterval(() => {
        if (!this.deps.interactive?.()) return this.stop()
        try { this.sample(this.read(), true) } catch { this.stop() }
      }, 5000)
      this.timer.unref()
      return { status: 'ok' }
    }
    if (req.action !== 'summary') return { status: 'invalid' }
    const cards = this.read()
    const session = req.session && cards.find(card => this.link(card.session) === req.session)?.session
    const summary = {
      ...this.sample(cards, !!this.tokens), available,
      rejectedDevice: !!this.rejected.device, rejectedActivity: !!this.rejected.activity,
      registeredDevice: !!this.tokens?.device, registeredActivity: !!this.tokens?.activity, failedPush: this.failed,
    }
    return { status: 'ok', session, explore: JSON.stringify(summary) }
  }

  private send(key: keyof Tokens, payload: object) {
    const tokens = this.tokens
    const token = tokens?.[key]
    if (!token || !tokens || !this.push) return
    void this.push(token, key === 'device' ? 'alert' : 'liveactivity', payload).catch(() => 0).then(status => {
      if (this.tokens !== tokens || status === 200) return
      this.failed = true
      if (status === 410 || status === 400) {
        this.rejected[key] = token
        delete tokens[key]
      }
      if (!tokens.device && !tokens.activity) {
        clearInterval(this.timer)
        this.tokens = undefined
      }
    })
  }

  private sample(cards: Cards, publish: boolean) {
    const current = new Map<string, string>()
    const counts = { working: 0, needsYou: 0, completed: 0, failed: 0 }
    for (const { session, state } of cards) {
      const before = this.previous.get(session)
      current.set(session, state)
      if (state !== 'idle') counts[state]++
      const ended = before === 'working' || before === 'needsYou'
      if (state === 'idle' && (ended || this.completed.has(session))) counts.completed++
      if (state === 'idle' && ended) this.completed.add(session)
      if (publish && state !== before && state !== 'working' && (ended || state === 'needsYou')) {
        this.send('device', { aps: { alert: { title: 'Orbit', body: message[state] }, sound: 'default' }, orbit: this.link(session) })
      }
    }
    for (const id of this.completed) if (current.get(id) !== 'idle') this.completed.delete(id)
    this.previous = current
    const now = Math.floor(Date.now() / 1000)
    const live = JSON.stringify(counts)
    if (publish && this.tokens?.activity && (live !== this.lastLive || now - this.refreshed >= 240)) {
      this.send('activity', { aps: { timestamp: now, event: 'update', 'content-state': counts, 'stale-date': now + 360 } })
      this.lastLive = live
      this.refreshed = now
    }
    return counts
  }
}
