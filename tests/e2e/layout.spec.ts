/**
 * Participant-grid layout with real LiveKit participants (1 → 12). For each count, measures the
 * host's tiles: none overlap, none are clipped, the canvas is used efficiently, and video renders.
 */
import { expect, test, type Page } from '@playwright/test'
import { createMeeting, join, newSecret, user, type Joined } from './helpers'

const NAMES = ['Host', 'Guest', 'Intruder', 'Removed', 'Stale', 'Late', 'Flow', 'P8', 'P9', 'P10', 'P11', 'P12']
const CAMS_ON = 6 // first N publish encrypted 1080p video; the rest join camera-off so 12 browsers fit on one machine
const SHOTS = process.env.LAYOUT_SHOTS // optional dir for screenshots

type Metrics = { tiles: number; cols: number; overlap: boolean; clipped: boolean; fill: number; videos: number; minW: number }

/** Resize, then let ResizeObserver → React re-render → paint complete before measuring. */
async function resize(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150)))))
}

async function measure(page: Page): Promise<Metrics> {
  return page.evaluate(() => {
    const grid = document.querySelector('[data-testid="participant-grid"]') as HTMLElement
    const g = grid.getBoundingClientRect()
    const tiles = [...grid.querySelectorAll<HTMLElement>('[data-testid$="-camera"]')].map((t) => t.getBoundingClientRect())
    const overlap = tiles.some((a, i) => tiles.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1))
    const scrolls = grid.scrollHeight > grid.clientHeight + 1
    const clipped = tiles.some((t) => t.left < g.left - 1 || t.right > g.right + 1 || (!scrolls && (t.top < g.top - 1 || t.bottom > g.bottom + 1)))
    const area = tiles.reduce((s, t) => s + t.width * t.height, 0)
    const videos = [...grid.querySelectorAll('video')].filter((v) => v.videoWidth > 0).length
    return { tiles: tiles.length, cols: Number(grid.dataset.cols), overlap, clipped, fill: area / (g.width * g.height), videos, minW: Math.min(...tiles.map((t) => t.width)) }
  })
}

test('Meet-style grid for 1, 2, 3, 4, 5, 6, 9 and 12 participants', async ({ browser, request }) => {
  test.setTimeout(600_000)
  const users = []
  for (const n of NAMES) users.push(await user(request, n))
  const code = await createMeeting(request, users[0])
  const secret = newSecret()
  const joined: Joined[] = []
  try {
    for (const target of [1, 2, 3, 4, 5, 6, 9, 12]) {
      while (joined.length < target) {
        const i = joined.length
        const j = await join(browser, users[i], code, secret, { cam: i < CAMS_ON, expectReady: false })
        await expect(j.page.getByTestId('e2ee-badge')).toHaveAttribute('data-state', 'encrypted', { timeout: 60_000 })
        joined.push(j)
      }
      const host = joined[0].page
      await resize(host, 1920, 1080)
      await expect(host.locator('[data-testid$="-camera"]')).toHaveCount(target)
      const camsExpected = Math.min(target, CAMS_ON)
      await expect.poll(async () => (await measure(host)).videos, { timeout: 30_000 }).toBe(camsExpected)
      const m = await measure(host)
      console.log(`desktop n=${target}: cols=${m.cols} fill=${(m.fill * 100).toFixed(0)}% minTileW=${m.minW.toFixed(0)} videos=${m.videos}`)
      expect(m.overlap, `overlap at n=${target}`).toBe(false)
      expect(m.clipped, `clipped at n=${target}`).toBe(false)
      expect(m.fill, `canvas usage at n=${target}`).toBeGreaterThan(target === 1 ? 0.75 : 0.55)
      if (SHOTS) await host.screenshot({ path: `${SHOTS}/grid-${target}.png` })

      // Side panel open: grid must reflow into the narrower canvas.
      await host.getByRole('button', { name: 'Chat' }).click()
      await resize(host, 1920, 1080) // settle after the panel changes the canvas
      await expect.poll(async () => (await measure(host)).clipped).toBe(false)
      expect((await measure(host)).overlap).toBe(false)
      if (SHOTS && (target === 4 || target === 12)) await host.screenshot({ path: `${SHOTS}/grid-${target}-chat.png` })
      await host.getByRole('button', { name: 'Close chat' }).click()
      await resize(host, 1920, 1080)

      // Phone viewport: fewer columns, tiles stay usable, nothing overlaps or spills sideways.
      await resize(host, 390, 844)
      await expect.poll(async () => (await measure(host)).clipped).toBe(false)
      const mm = await measure(host)
      console.log(`mobile  n=${target}: cols=${mm.cols} minTileW=${mm.minW.toFixed(0)}`)
      expect(mm.overlap).toBe(false)
      expect(mm.cols).toBeLessThanOrEqual(2)
      expect(mm.minW).toBeGreaterThanOrEqual(140)
      if (SHOTS && [3, 6, 12].includes(target)) await host.screenshot({ path: `${SHOTS}/grid-${target}-mobile.png` })
    }

    // Leaving: grid recomputes for the remaining participants.
    const host = joined[0].page
    await resize(host, 1920, 1080)
    for (const j of joined.splice(4)) {
      await j.page.getByRole('button', { name: 'Leave meeting' }).click()
      await j.ctx.close()
    }
    await expect(host.locator('[data-testid$="-camera"]')).toHaveCount(4)
    await expect.poll(async () => (await measure(host)).cols).toBe(2)
    const m = await measure(host)
    expect(m.overlap || m.clipped).toBe(false)
    expect(m.fill).toBeGreaterThan(0.55)
  } finally {
    await Promise.all(joined.map((j) => j.ctx.close()))
  }
})
