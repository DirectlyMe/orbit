import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect } from 'node:http2'

export type Push = (token: string, kind: 'alert' | 'liveactivity', payload: object) => Promise<number>

// Optional self-hosted provider. The signing key stays on the user's Mac.
export function applePush(env = process.env, dial = connect): Push | undefined {
  const { ORBIT_APNS_KEY: path, ORBIT_APNS_KEY_ID: kid, ORBIT_APNS_TEAM: iss, ORBIT_APNS_ENV: mode } = env
  if (!path || !kid || !iss || !['development', 'production'].includes(mode ?? '')) return
  try {
    const key = createPrivateKey(readFileSync(path))
    if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return
    const host = mode === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
    let issued = 0
    let bearer = ''
    const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url')
    return async (token, kind, payload) => {
      const now = Math.floor(Date.now() / 1000)
      if (!bearer || now - issued >= 3000 || issued > now) {
        const input = encode({ alg: 'ES256', kid }) + '.' + encode({ iss, iat: now })
        bearer = input + '.' + sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
        issued = now
      }
      return new Promise<number>(resolve => {
        const client = dial(host)
        const done = (status = 0) => {
          clearTimeout(deadline)
          client.destroy()
          resolve(status)
        }
        const deadline = setTimeout(() => done(), 12000)
        client.on('error', () => done())
        const live = kind === 'liveactivity'
        const request = client.request({
          ':method': 'POST', ':path': '/3/device/' + token,
          authorization: 'bearer ' + bearer,
          'apns-push-type': kind, 'apns-priority': live ? '5' : '10',
          'apns-expiration': String(now + (live ? 90 : 300)),
          'apns-topic': 'com.jinkxed.orbit.mobile.pilot' + (live ? '.push-type.liveactivity' : ''),
        })
        request.on('error', () => done())
        request.on('response', headers => done(Number(headers[':status'])))
        request.end(JSON.stringify(payload))
      })
    }
  } catch { return undefined }
}
