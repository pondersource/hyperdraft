const { defineConfig, devices } = require('@playwright/test');

const app = 'http://127.0.0.1:8280';

module.exports = defineConfig({
  testDir: '.',
  testMatch: '*.spec.cjs',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  use: {
    baseURL: app,
    locale: 'en-US',
    serviceWorkers: 'block',
    // The app leaves out its editor when the browser calls itself HeadlessChrome.
    userAgent: devices['Desktop Chrome'].userAgent,
    // The list of storages is always open and covers the notes in a lower window.
    viewport: { width: 1280, height: 1400 },
    // Other hosts can not be reached.
    launchOptions: { args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] },
  },
  projects: [
    { name: 'stub', testIgnore: 'remotestorage.spec.cjs' },
    { name: 'real rs.js', testMatch: 'remotestorage.spec.cjs' },
  ],
  webServer: [
    {
      // The app must be built already. This adds the page with the stand-in for rs.js.
      command: 'npx rollup --silent --config acceptance/rollup-stub.js && npm start',
      cwd: '..',
      env: { HOST: '127.0.0.1', PORT: '8280', NODE_ENV: 'production' },
      url: app + '/write',
      timeout: 180_000,
      stderr: 'ignore',
    },
    { command: 'node rs-stub/storage-server.cjs 8281', url: 'http://127.0.0.1:8281' },
  ],
});
