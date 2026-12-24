const { defineConfig } = require('@playwright/test')

const port = 2100

module.exports = defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  use: { baseURL: `http://localhost:${port}`, trace: 'retain-on-failure' },
  webServer: {
    command: 'node app.js',
    url: `http://localhost:${port}/status`,
    // Otherwise with the settings in the repository, which are what people play with.
    env: { PORT: String(port), ADMIN_PASSWORD: 'only for the tests' },
  },
})
