const { loadSettings } = require('./server/config.js')
const { createServer } = require('./server/server.js')
const { createRedisStore } = require('./server/store.js')
const { scheduleDailyRestart } = require('./server/daily-restart.js')

const settings = loadSettings()
const { httpServer, announce, close } = createServer(settings, {
  store: settings.redisUrl && createRedisStore(settings.redisUrl),
})

httpServer.listen(settings.port, () => {
  console.log(`Clues For Two is running at http://localhost:${httpServer.address().port}`)
  if (settings.requireHttps) console.log('HTTPS required')
})

if (settings.doDailyRestart) scheduleDailyRestart(settings, announce)

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    setTimeout(() => process.exit(1), 10_000).unref()
    close().then(() => process.exit(0))
  })
}
