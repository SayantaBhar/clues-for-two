const { createClient } = require('@redis/client')

const COMMAND_TIMEOUT = 3000

// Keeps text outside of this process, in Redis or anything compatible such as
// Valkey. Every method can fail, and callers have to cope with that.
// Tests use an imitation with the same methods, see test/helpers.js.
function createRedisStore(url) {
  const client = createClient({
    url,
    disableOfflineQueue: true,    // fail right away while there is no connection
    commandOptions: { timeout: COMMAND_TIMEOUT },
  })
  let working = null
  client.on('ready', () => {
    if (!working) console.log('Connected to the store, games are saved')
    working = true
  })
  client.on('error', e => {
    if (working !== false) console.error('No connection to the store, games are not saved:', e.message || e.code)
    working = false
  })
  const connected = client.connect()
  connected.catch(() => {})   // reported above

  return {
    connect: () => connected,
    get: key => client.get(key),
    set: (key, value, seconds) => client.set(key, value, { EX: seconds }),
    setIfMissing: (key, value, seconds) => client.set(key, value, { EX: seconds, NX: true }),
    extend: (key, seconds) => client.expire(key, seconds),
    delete: key => client.del(key),
    async keys(prefix) {
      const found = new Set()
      for await (const keys of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 100 })) keys.forEach(key => found.add(key))
      return [...found]
    },
    close: () => client.destroy(),
  }
}

module.exports = { createRedisStore }
