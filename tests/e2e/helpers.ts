import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { expect, type Browser, type BrowserContext, type Page, type APIRequestContext } from '@playwright/test'

const API = 'http://127.0.0.1:8000/api'
export const PASSWORD = 'e2e-password-not-secret'

export type TestUser = { id: number; token: string; name: string }

const cache = new Map<string, TestUser>()

/** Log in once per run, registering on first use (stays under the API's login/registration rate limits). */
export async function user(request: APIRequestContext, name: string): Promise<TestUser> {
  const hit = cache.get(name)
  if (hit) return hit
  const email = `e2e-${name.toLowerCase()}@example.com`
  let r = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } })
  if (r.status() === 401) r = await request.post(`${API}/auth/register`, { data: { email, display_name: name, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBeTruthy()
  const body = await r.json()
  const u = { id: body.user.id, token: body.access_token, name }
  cache.set(name, u)
  return u
}

export async function createMeeting(request: APIRequestContext, host: TestUser) {
  const r = await request.post(`${API}/meetings`, { headers: { Authorization: `Bearer ${host.token}` }, data: { title: 'E2EE verification' } })
  expect(r.ok()).toBeTruthy()
  return (await r.json()).code as string
}

/** Same format the host's browser generates: 32 random bytes, base64url. */
export const newSecret = () => randomBytes(32).toString('base64url')

/** Every byte a page sends to any server: HTTP requests and WebSocket frames (LiveKit signaling). */
export function recordTraffic(page: Page, sink: Buffer[]) {
  page.on('request', (req) => {
    sink.push(Buffer.from(req.url()), Buffer.from(JSON.stringify(req.headers())))
    const body = req.postDataBuffer()
    if (body) sink.push(body)
  })
  page.on('websocket', (ws) => {
    sink.push(Buffer.from(ws.url()))
    ws.on('framesent', (f) => sink.push(typeof f.payload === 'string' ? Buffer.from(f.payload) : f.payload))
  })
}

export function trafficContains(sink: Buffer[], needle: Buffer) {
  return sink.some((b) => b.includes(needle))
}

export type Joined = { ctx: BrowserContext; page: Page; user: TestUser }

export async function admitParticipant(request: APIRequestContext, host: TestUser, code: string, participant: TestUser) {
  for (let i = 0; i < 30; i++) {
    const res = await request.get(`${API}/meetings/${code}/waiting`, { headers: { Authorization: `Bearer ${host.token}` } })
    if (res.ok()) {
      const list = await res.json()
      const req = list.find((p: any) => p.user_id === participant.id)
      if (req) {
        await request.post(`${API}/meetings/${code}/waiting/${req.request_id}/admit`, { headers: { Authorization: `Bearer ${host.token}` } })
        return
      }
    }
    await new Promise((r) => setTimeout(r, 200))
  }
}

export async function join(
  browser: Browser,
  u: TestUser,
  code: string,
  secret: string,
  opts: { cam?: boolean; traffic?: Buffer[]; expectReady?: boolean; host?: TestUser; request?: APIRequestContext } = {},
): Promise<Joined> {
  const ctx = await browser.newContext()
  await ctx.addInitScript((t) => {
    localStorage.setItem('nearbyt:token', t)
    localStorage.setItem('vyntra:token', t)
  }, u.token)
  const page = await ctx.newPage()
  if (opts.traffic) recordTraffic(page, opts.traffic)
  await page.goto(`/m/${code}#k=${secret}`)
  if (opts.cam ?? true) {
    await page.getByRole('button', { name: 'Turn camera on' }).click()
    await expect(page.getByRole('button', { name: 'Turn camera off' })).toBeVisible() // preview acquired
  }
  await page.getByRole('button', { name: /^Join as/ }).click()
  if (opts.host && opts.request && u.id !== opts.host.id) {
    await admitParticipant(opts.request, opts.host, code, u)
  }
  await expect(page.getByTestId('e2ee-badge')).toBeVisible()
  if (opts.expectReady ?? true) await expect(page.getByTestId('e2ee-badge')).toHaveAttribute('data-state', 'encrypted')
  return { ctx, page, user: u }
}

/** framesDecoded for `from`'s camera as seen by `viewer` — only grows if decryption succeeds. */
export async function framesDecoded(viewer: Page, from: TestUser, source = 'camera'): Promise<number> {
  return viewer.evaluate(async ([identity, source]) => {
    const room = (window as any).__nearbyt?.room ?? (window as any).__vyntra?.room
    const p = room.remoteParticipants.get(identity)
    const pub = p && [...p.trackPublications.values()].find((t: any) => t.source === source)
    const receiver = pub?.track?.receiver
    if (!receiver) return 0
    let n = 0
    ;(await receiver.getStats()).forEach((s: any) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') n = s.framesDecoded ?? 0
    })
    return n
  }, [String(from.id), source])
}

/** Frames decoded over a window of time (0 ⇒ the viewer cannot decrypt). */
export async function decodeRate(viewer: Page, from: TestUser, ms = 4000, source = 'camera') {
  const a = await framesDecoded(viewer, from, source)
  await viewer.waitForTimeout(ms)
  return (await framesDecoded(viewer, from, source)) - a
}

export async function epochOf(page: Page): Promise<number> {
  return page.evaluate(() => ((window as any).__nearbyt ?? (window as any).__vyntra).km.epoch)
}

/** Raw bytes of the page's current epoch key (memory only; read here to prove it never hits the wire). */
export async function currentKey(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(() => [...new Uint8Array(((window as any).__nearbyt ?? (window as any).__vyntra).km.currentKey)])
  return Buffer.from(bytes)
}
