const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadSettings } = require('../server/config.js')
const { scheduleDailyRestart } = require('../server/daily-restart.js')

// The fake clock only reaches each timer at its own time if it moves in small steps.
const wait = (t, minutes) => { for (let i = 0; i < minutes * 60; i++) t.mock.timers.tick(1000) }

const NO_FILE = '/no/such/file.js'

function localSettings(t, source) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clues-'))
  t.after(() => fs.rmSync(directory, { recursive: true }))
  const file = path.join(directory, 'local_settings.js')
  fs.writeFileSync(file, source)
  return file
}

test('the environment wins over local settings, which win over the defaults', t => {
  const file = localSettings(t, 'module.exports = { timeout: 5, consensus: "consensus" }')
  const settings = loadSettings({ cluesfortwo_settings: '{"timeout": 7}', PORT: '1234', REQUIRE_HTTPS: 'true' }, file)
  assert.equal(settings.timeout, 7)
  assert.equal(settings.consensus, 'consensus')
  assert.equal(settings.minGuessDelay, 1000)
  assert.equal(settings.port, '1234')
  assert.equal(settings.requireHttps, true)
  assert.equal(loadSettings({}, NO_FILE).timeout, 2100)
  assert.equal(loadSettings({ REQUIRE_HTTPS: 'false' }, NO_FILE).requireHttps, false)
})

test('settings that cannot be used are reported', t => {
  const error = t.mock.method(console, 'error', () => {})
  for (const json of ['{nope', '[1]', '"text"', 'null']) {
    assert.equal(loadSettings({ cluesfortwo_settings: json }, NO_FILE).timeout, 2100)
  }
  assert.equal(error.mock.callCount(), 4)
  assert.throws(() => loadSettings({}, localSettings(t, 'require("no-such-module")')), /no-such-module/)
})

test('the daily restart warns once and restarts once', async t => {
  const start = new Date(2026, 0, 1, 1, 19, 30)
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: start })
  const request = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }))
  const messages = []
  const settings = {
    herokuApp: 'my-app', restartHour: 1, restartMinute: 30, restartWarningHour: 1, restartWarningMinute: 20,
  }
  scheduleDailyRestart(settings, message => messages.push(message))
  wait(t, 5)
  assert.equal(messages.length, 1)
  assert.equal(request.mock.callCount(), 0)
  wait(t, 10)
  assert.equal(messages.length, 2)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(request.mock.calls[0].arguments[0], 'https://api.heroku.com/apps/my-app/dynos')
})

test('starting up during the restart minute does not restart again', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: new Date(2026, 0, 1, 1, 30, 10) })
  const request = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }))
  scheduleDailyRestart({ restartHour: 1, restartMinute: 30, restartWarningHour: 1, restartWarningMinute: 20 }, () => {})
  wait(t, 5)
  assert.equal(request.mock.callCount(), 0)
})
