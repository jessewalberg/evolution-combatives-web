import { defineConfig, devices } from '@playwright/test'

const side = process.env.SIDE
if (process.platform !== 'linux' || !['main', 'candidate'].includes(side ?? '')) {
  throw new Error('Use the isolated Linux runner')
}

const shell = process.env.SHELL_REFLOW === '1'

export default defineConfig({
  testDir: shell ? '../../scripts' : '.',
  testMatch: shell ? 'verify-admin-shell-narrow.mjs' : 'users.proof.ts',
  workers: 1,
  retries: 0,
  timeout: 60_000,
  outputDir: `/proof/${side}/results`,
  snapshotPathTemplate: '/proof/main/{projectName}-{arg}{ext}',
  updateSnapshots: side === 'main' ? 'all' : 'none',
  expect: { timeout: 15_000, toHaveScreenshot: { threshold: 0.05 } },
  use: { baseURL: 'http://127.0.0.1:54321', timezoneId: 'UTC', locale: 'en-US' },
  webServer: [
    { command: 'node gateway.mjs', port: 54321 },
    {
      command: 'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 3000 --strictPort',
      cwd: '/app',
      url: 'http://127.0.0.1:3000/login',
    },
  ],
  projects: shell ? [{ name: 'shell', use: devices['Desktop Chrome'] }] : [320, 390, 1440].map(width => ({
    name: String(width),
    use: {
      ...devices['Desktop Chrome'],
      viewport: { width, height: width === 1440 ? 900 : 844 },
      isMobile: width < 1440,
      hasTouch: width < 1440,
    },
  })),
})
