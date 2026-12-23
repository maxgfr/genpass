import { defineConfig, devices } from '@playwright/test'

const BASE = 'http://localhost:4173/genpass/'

/** Runs on the production build (`npm run build` first): the dev server has no CSP and no PDF fonts. */
export default defineConfig({
  testDir: 'e2e',
  // Not *.spec.ts or *.test.ts, which vitest would pick up.
  testMatch: '**/*.e2e.ts',
  timeout: 30_000,
  globalTimeout: 300_000,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'github' : 'list',
  use: { ...devices['Desktop Chrome'], baseURL: BASE, serviceWorkers: 'block' },
  webServer: {
    command: 'npm run preview -- --port 4173 --strictPort',
    url: BASE,
    reuseExistingServer: !process.env.CI,
  },
})
