const crypto = require('crypto')

const PREFIX = 'clues-for-two:'
const HOST_KEY = PREFIX + 'host'
const ROOM_PREFIX = PREFIX + 'room:'
const releasedKey = id => `${PREFIX}released:${id}`

const HOST_SECONDS = 10               // how long a server that crashed still counts as the host
const ROOM_SECONDS = 24 * 60 * 60
const CONNECT_TIMEOUT = 5000
const HANDOVER_TIMEOUT = 4000

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

function withTimeout(promise, ms) {
  let timeout
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timeout = setTimeout(() => reject(new Error('Timed out')), ms) }),
  ]).finally(() => clearTimeout(timeout))
}

// Saves rooms in a store, so that games survive a restart.
//
// During a deploy, the old and the new server run at the same time for a while.
// Only one of them may be the host, or there would be two versions of a game.
// A new server becomes the host by putting its id in the store. The old one
// notices, saves its rooms, and says that it is done.
function createKeeper(store) {
  const id = crypto.randomUUID()

  // Returns the saved rooms, once the previous host has let go of them. With
  // onlyIfFree, returns null if there is another host.
  async function takeOver({ onlyIfFree = false } = {}) {
    await withTimeout(store.connect(), CONNECT_TIMEOUT)
    const previous = await store.get(HOST_KEY)
    if (onlyIfFree && previous && previous !== id) return null
    await store.delete(releasedKey(id))
    await store.set(HOST_KEY, id, HOST_SECONDS)
    if (previous && previous !== id) {
      const deadline = Date.now() + HANDOVER_TIMEOUT
      while (Date.now() < deadline && !await store.get(releasedKey(previous))) await wait(100)
    }
    const rooms = []
    for (const key of await store.keys(ROOM_PREFIX)) {
      try {
        rooms.push(JSON.parse(await store.get(key)))
      } catch (e) {
        console.error('Skipping a saved room that cannot be read:', e.message)
      }
    }
    return rooms.filter(Boolean)
  }

  // Call regularly while hosting. Returns
  //   'host'      still the host
  //   'replaced'  another server is waiting for release()
  //   'reset'     the store lost everything, so all rooms have to be saved again
  async function check() {
    const host = await store.get(HOST_KEY)
    if (host && host !== id) return 'replaced'
    if (host) {
      await store.extend(HOST_KEY, HOST_SECONDS)
      return 'host'
    }
    await store.setIfMissing(HOST_KEY, id, HOST_SECONDS)
    return 'reset'
  }

  async function release() {
    if (await store.get(HOST_KEY) === id) await store.delete(HOST_KEY)
    await store.set(releasedKey(id), 'yes', HOST_SECONDS * 6)
  }

  return {
    takeOver,
    check,
    release,
    saveRoom: (key, room) => store.set(ROOM_PREFIX + key, JSON.stringify(room), ROOM_SECONDS),
    deleteRoom: key => store.delete(ROOM_PREFIX + key),
    close: () => store.close(),
  }
}

module.exports = { createKeeper }
