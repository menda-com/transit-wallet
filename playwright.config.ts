import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:3010'
const systemChromium = '/usr/bin/chromium'
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
  (existsSync(systemChromium) ? systemChromium : undefined)

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  workers: 2,
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: { executablePath },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node scripts/ocr-assets.mjs && vite --host 127.0.0.1 --port 3010 --strictPort --bypass-lock',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
})
