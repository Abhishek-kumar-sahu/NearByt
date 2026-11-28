import { defineConfig, devices } from '@playwright/test'

const win = process.platform === 'win32'
const uvicorn = win ? '.venv/Scripts/uvicorn' : '.venv/bin/uvicorn'

// Requires MySQL + LiveKit running (`docker compose up -d` at repo root) and backend/.env configured.
export default defineConfig({
  testDir: '.',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    // localhost is a secure context, so WebCrypto, getUserMedia and E2EE work without TLS.
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        permissions: ['camera', 'microphone'],
        launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--auto-select-desktop-capture-source=Entire screen'] },
      },
    },
  ],
  webServer: [
    { command: `${uvicorn} app.main:app --port 8000`, cwd: '../../backend', url: 'http://127.0.0.1:8000/api/health', reuseExistingServer: true },
    { command: 'npx vite --port 5173 --strictPort', cwd: '../../frontend', url: 'http://localhost:5173', reuseExistingServer: true },
  ],
})
