import { expect, test } from '@playwright/test'
import { PASSWORD, user } from './helpers'

test('landing page labels the room illustration as a preview', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Meetings that stay')
  await expect(page.getByLabel(/preview, not a live meeting/)).toBeVisible()
})

test('sign in, create a meeting, and land in the lobby with devices off', async ({ page, request }) => {
  await user(request, 'Flow') // ensure account exists
  await page.goto('/app')
  await expect(page).toHaveURL(/\/login/)
  await page.getByLabel('Email').fill('e2e-flow@example.com')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: /Hi, Flow/ })).toBeVisible()

  await page.getByLabel('Meeting title').fill('Design review')
  await page.getByRole('button', { name: 'Create' }).click()
  await expect(page).toHaveURL(/\/m\/[a-z]{3}-[a-z]{4}-[a-z]{3}#k=[A-Za-z0-9_-]{43}$/)
  await expect(page.getByRole('heading', { name: 'Design review' })).toBeVisible()
  // camera/mic are opt-in
  await expect(page.getByRole('button', { name: 'Turn camera on' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Turn microphone on' })).toBeVisible()
})

test('invite link without its key is refused', async ({ page, request }) => {
  const u = await user(request, 'Flow')
  await page.addInitScript((t) => {
    localStorage.setItem('nearbyt:token', t)
    localStorage.setItem('vyntra:token', t)
  }, u.token)
  const r = await request.post('http://127.0.0.1:8000/api/meetings', { headers: { Authorization: `Bearer ${u.token}` }, data: { title: 'x' } })
  const { code } = await r.json()
  await page.goto(`/m/${code}`)
  await expect(page.getByRole('heading', { name: 'This link is missing its key' })).toBeVisible()
})

test('mobile layout renders the dashboard without horizontal overflow', async ({ page, request }) => {
  const u = await user(request, 'Flow')
  await page.setViewportSize({ width: 375, height: 740 })
  await page.addInitScript((t) => {
    localStorage.setItem('nearbyt:token', t)
    localStorage.setItem('vyntra:token', t)
  }, u.token)
  await page.goto('/app')
  await expect(page.getByRole('heading', { name: /Hi, Flow/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
