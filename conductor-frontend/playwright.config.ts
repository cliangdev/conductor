import { defineConfig } from '@playwright/test'

const baseURL = process.env.PW_BASE_URL ?? 'http://localhost:3000'

export default defineConfig({
  testDir: './tests/e2e',
  // Vitest unit tests (*.test.ts) live next to the Playwright specs; only *.spec.ts is Playwright's.
  testMatch: '**/*.spec.ts',
  // Platform in the path: Linux and macOS rasterise differently. Only `linux` baselines are committed.
  snapshotPathTemplate: '{testDir}/__screenshots__/{platform}/{testFilePath}/{arg}{ext}',
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL,
    screenshot: 'only-on-failure',
    video: 'off',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
    },
    {
      // Live-stack specs: need a running backend and the `setup` login.
      name: 'e2e',
      dependencies: ['setup'],
      testIgnore: [/mobile\//, /visual\//, /a11y\//, /auth\.setup\.ts/],
      use: { storageState: 'tests/e2e/.auth/user.json' },
    },
    {
      // Backend-free (API mocked in the browser), independent of `setup`. Run against `next start`.
      name: 'mobile',
      testMatch: /mobile\/.*\.spec\.ts/,
      testIgnore: /mobile\/tablet\.spec\.ts/,
      use: {
        viewport: { width: 375, height: 667 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
      },
    },
    {
      // Tablet: the mobile overflow spec at 820px (phone flow specs stay phone-only), plus the 560px document rule.
      name: 'tablet',
      testMatch: [/mobile\/overflow\.spec\.ts/, /mobile\/tablet\.spec\.ts/],
      use: {
        viewport: { width: 820, height: 1180 },
        hasTouch: true,
        deviceScaleFactor: 2,
      },
    },
    {
      // Visual baselines (1280px light and dark, plus one phone page). Backend-free; Linux baselines only,
      // made with scripts/pw-docker.sh. Gates CI (job `visual-a11y`).
      name: 'visual',
      testMatch: /visual\/.*\.visual\.spec\.ts/,
    },
    {
      // axe-core accessibility scans of the same pages (1280px). Backend-free.
      name: 'a11y',
      testMatch: /a11y\/.*\.spec\.ts/,
    },
  ],
})
