/**
 * E2EE verification against a real LiveKit SFU with fake camera devices.
 * Proves: (1) key holders decrypt, (2) non-holders can't, (3) servers never see keys,
 * (4) rotation after removal locks out stale keys while newcomers and rejoiners get the new key.
 */
import { Buffer } from 'node:buffer'
import { expect, test } from '@playwright/test'
import { createMeeting, currentKey, decodeRate, epochOf, join, newSecret, trafficContains, user, type Joined } from './helpers'

const open: Joined[] = []
test.afterEach(async () => {
  await Promise.all(open.splice(0).map((j) => j.ctx.close()))
})

test('key holders decrypt media; a participant with the wrong key cannot; servers never see the key', async ({ browser, request }) => {
  const [host, guest, intruder] = await Promise.all([user(request, 'Host'), user(request, 'Guest'), user(request, 'Intruder')])
  const code = await createMeeting(request, host)
  const secret = newSecret()
  const traffic: Buffer[] = []

  const a = await join(browser, host, code, secret, { traffic, host, request })
  const b = await join(browser, guest, code, secret, { traffic, host, request })
  // Intruder is authorized by the backend (has an account + the code) but holds a different key.
  const c = await join(browser, intruder, code, newSecret(), { traffic, host, request })
  open.push(a, b, c)

  // (1) correct key ⇒ frames decode in both directions
  await expect.poll(() => decodeRate(b.page, host), { timeout: 30_000 }).toBeGreaterThan(10)
  await expect.poll(() => decodeRate(a.page, guest), { timeout: 30_000 }).toBeGreaterThan(10)
  // The SFU itself reports the tracks as E2EE (GCM), i.e. it only ever held ciphertext.
  expect(
    await b.page.evaluate((id) => {
      const p = ((window as any).__nearbyt ?? (window as any).__vyntra).room.remoteParticipants.get(id)
      return [...p.trackPublications.values()].every((t: any) => t.isEncrypted)
    }, String(host.id)),
  ).toBe(true)

  // (2) wrong key ⇒ nothing decodes and the UI flags the mismatch
  expect(await decodeRate(c.page, host, 6000)).toBe(0)
  expect(await decodeRate(a.page, intruder, 3000)).toBe(0)
  await expect(c.page.getByText('Your meeting key doesn’t match')).toBeVisible()

  // (3) neither the secret nor the derived media key ever leaves a browser
  const epoch0Key = await currentKey(a.page)
  expect(epoch0Key.length).toBe(32)
  expect(traffic.length).toBeGreaterThan(20)
  for (const needle of [Buffer.from(secret), Buffer.from(secret, 'base64url'), epoch0Key, Buffer.from(epoch0Key.toString('base64url'))]) {
    expect(trafficContains(traffic, needle)).toBe(false)
  }
})

test('removal rotates the key: stale holders lose access, newcomers and rejoiners get the new key', async ({ browser, request }) => {
  const [host, removed, stale, late] = await Promise.all([user(request, 'Host'), user(request, 'Removed'), user(request, 'Stale'), user(request, 'Late')])
  const code = await createMeeting(request, host)
  const secret = newSecret()
  const traffic: Buffer[] = []

  const a = await join(browser, host, code, secret, { traffic, host, request })
  const r = await join(browser, removed, code, secret, { traffic, host, request })
  const s = await join(browser, stale, code, secret, { traffic, host, request })
  open.push(a, r, s)
  await expect.poll(() => decodeRate(s.page, host), { timeout: 30_000 }).toBeGreaterThan(10)

  // `stale` simulates someone who keeps the old key and still receives packets (e.g. a removed user
  // colluding with a compromised SFU): it ignores all future key deliveries.
  await s.page.evaluate(() => (((window as any).__nearbyt ?? (window as any).__vyntra).km.frozen = true))

  // Host removes a participant through the UI.
  await a.page.getByRole('button', { name: 'People' }).click()
  await a.page.getByRole('button', { name: `Actions for ${removed.name}` }).click()
  await a.page.getByRole('menuitem', { name: 'Remove from meeting' }).click()
  await a.page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(r.page.getByText('You were removed from the meeting')).toBeVisible()
  await expect.poll(() => epochOf(a.page)).toBe(1)

  // Removed user is refused a new room token.
  const rejoin = await request.post(`http://127.0.0.1:8000/api/meetings/${code}/join`, { headers: { Authorization: `Bearer ${removed.token}` } })
  expect(rejoin.status()).toBe(403)

  // Stale epoch-0 key can no longer decrypt the host's media.
  expect(await epochOf(s.page)).toBe(0)
  await s.page.waitForTimeout(1500) // let in-flight epoch-0 frames drain
  expect(await decodeRate(s.page, host, 5000)).toBe(0)

  // A newcomer (backend says epoch 1) gets the new key peer-to-peer and decrypts.
  const l = await join(browser, late, code, secret, { traffic, host, request })
  open.push(l)
  await expect.poll(() => epochOf(l.page)).toBe(1)
  await expect.poll(() => decodeRate(l.page, host), { timeout: 30_000 }).toBeGreaterThan(10)
  await expect.poll(() => decodeRate(a.page, late), { timeout: 30_000 }).toBeGreaterThan(10)

  // Rejoin (reload ⇒ fresh ECDH key pair) still receives the current key.
  await l.page.reload()
  await l.page.getByRole('button', { name: /^Join as/ }).click()
  await expect(l.page.getByTestId('e2ee-badge')).toHaveAttribute('data-state', 'encrypted')
  await expect.poll(() => epochOf(l.page)).toBe(1)
  await expect.poll(() => decodeRate(l.page, host), { timeout: 30_000 }).toBeGreaterThan(10)

  // The rotated random key never appeared on the wire either.
  const epoch1Key = await currentKey(a.page)
  expect(trafficContains(traffic, epoch1Key)).toBe(false)
  expect(trafficContains(traffic, Buffer.from(epoch1Key.toString('base64url')))).toBe(false)
})

test('screen share: presenter sees a notice instead of a self-mirror; viewers decrypt the share', async ({ browser, request }) => {
  const [host, guest] = await Promise.all([user(request, 'Host'), user(request, 'Guest')])
  const code = await createMeeting(request, host)
  const secret = newSecret()
  const a = await join(browser, host, code, secret, { cam: false })
  const b = await join(browser, guest, code, secret, { cam: false })
  open.push(a, b)

  await a.page.getByRole('button', { name: 'Present screen' }).click()
  await expect(a.page.getByText('You’re presenting to everyone')).toBeVisible()
  await expect(a.page.getByTestId(`tile-${host.id}-screen_share`).locator('video')).toHaveCount(0)

  await expect(b.page.getByTestId(`tile-${host.id}-screen_share`).locator('video')).toBeVisible()
  await expect.poll(() => decodeRate(b.page, host, 3000, 'screen_share'), { timeout: 30_000 }).toBeGreaterThan(0)

  await a.page.getByRole('button', { name: 'Stop presenting' }).first().click()
  await expect(b.page.getByTestId(`tile-${host.id}-screen_share`)).toHaveCount(0)
})

test('encrypted chat works both ways without dropping the meeting', async ({ browser, request }) => {
  const [host, guest] = await Promise.all([user(request, 'Host'), user(request, 'Guest')])
  const code = await createMeeting(request, host)
  const secret = newSecret()
  const a = await join(browser, host, code, secret, { cam: false })
  const b = await join(browser, guest, code, secret, { cam: false })
  open.push(a, b)
  const errors: string[] = []
  for (const j of [a, b]) j.page.on('pageerror', (e) => errors.push(e.message))

  const say = async (from: Joined, to: Joined, text: string) => {
    if (!(await from.page.getByLabel('Chat message').isVisible())) await from.page.getByRole('button', { name: 'Chat' }).click()
    await from.page.getByLabel('Chat message').fill(text)
    await from.page.getByRole('button', { name: 'Send message' }).click()
    if (!(await to.page.getByLabel('Chat message').isVisible())) await to.page.getByRole('button', { name: 'Chat' }).click()
    await expect(to.page.getByText(text)).toBeVisible()
  }
  await say(a, b, 'hello from host')
  await say(b, a, 'reply from guest')
  await say(a, b, 'and back again')

  for (const j of [a, b]) {
    expect(await j.page.evaluate(() => ((window as any).__nearbyt ?? (window as any).__vyntra).room.state)).toBe('connected')
    await expect(j.page.getByTestId('e2ee-badge')).toHaveAttribute('data-state', 'encrypted')
  }
  expect(errors).toEqual([])
})
