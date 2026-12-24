const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const { io } = require('socket.io-client')
const defaults = require('../settings.js')
const { createServer } = require('../server/server.js')
const { createFakeStore } = require('./helpers.js')

let server, url, clients

async function start(overrides = {}, store = null) {
  server = createServer({ ...defaults, ...overrides }, { log() {}, store })
  await new Promise(resolve => server.httpServer.listen(0, resolve))
  url = `http://localhost:${server.httpServer.address().port}`
}

beforeEach(async () => {
  clients = []
  await start()
})
afterEach(async () => {
  clients.forEach(client => client.close())
  await server.close()
})

async function connect() {
  const socket = io(url, { forceNew: true, transports: ['websocket'], reconnection: false })
  clients.push(socket)
  socket.on('gameState', state => { socket.state = state })
  socket.on('session', ({ token }) => { socket.token = token })
  socket.on('customWords', ({ words }) => { socket.words = words })
  await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject) })
  socket.send_ = (event, data) => socket.timeout(2000).emitWithAck(event, data)
  return socket
}

async function until(check, timeout = 3000) {
  for (let i = 0; i < timeout / 10; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`Timed out waiting for: ${check}`)
}

const credentials = (nickname, extra) => ({ nickname, room: 'Den', password: 'pw', ...extra })
const status = async () => (await fetch(url + '/status')).text()

test('players create, join and leave a room', async () => {
  const [ann, bob] = [await connect(), await connect()]
  assert.equal((await ann.send_('createRoom', credentials('Ann'))).ok, true)
  assert.equal((await bob.send_('joinRoom', credentials('Bob', { room: ' den ' }))).ok, true, 'names ignore case')
  await until(() => ann.state.players.length === 2)
  assert.deepEqual(ann.state.players.map(p => p.team), ['red', 'blue'])
  assert.equal(await status(), '{"players":2,"rooms":1}')
  await bob.send_('leaveRoom')
  await until(() => ann.state.players.length === 1)
  await ann.send_('leaveRoom')
  assert.equal(await status(), '{"players":0,"rooms":0}', 'redeploy.sh relies on this exact text')
})

test('bad credentials are refused, naming the field to fix', async () => {
  const [ann, bob] = [await connect(), await connect()]
  assert.equal((await ann.send_('joinRoom', credentials('Ann'))).field, 'room')
  assert.equal((await ann.send_('createRoom', credentials('  '))).field, 'nickname')
  assert.equal((await ann.send_('createRoom', credentials('Ann', { room: '' }))).field, 'room')
  await ann.send_('createRoom', credentials('Ann'))
  assert.equal((await bob.send_('createRoom', credentials('Bob'))).field, 'room')
  assert.equal((await bob.send_('joinRoom', credentials('Bob', { password: 'no' }))).field, 'password')
})

test('malformed messages do not bring the server down', async t => {
  const junk = [undefined, null, 0, 'x', [], {}, { room: {} }, { index: 99 }, { index: 'x', gameId: 1 }, { word: {}, count: [] },
    { team: '__proto__', name: 'constructor' }, { pack: null }, { seconds: 'NaN' }, { text: 5 }, { token: {} }]
  const events = ['createRoom', 'joinRoom', 'resume', 'joinTeam', 'becomeSpymaster', 'randomizeTeams', 'resetScoreboard',
    'switchDifficulty', 'switchMode', 'switchConsensus', 'setTimer', 'colorChange', 'changeCards', 'customWords',
    'newGame', 'declareClue', 'endTurn', 'clickTile', 'active', 'leaveRoom', 'nonsense']
  const errors = t.mock.method(console, 'error', () => {})
  for (const inRoom of [false, true]) {
    for (const event of events) {
      // A connection each, so that the rate limit doesn't swallow the junk.
      const client = await connect()
      if (inRoom) assert.equal((await client.send_('createRoom', credentials('Ann', { room: '__proto__' + event }))).ok, true)
      junk.forEach(data => client.emit(event, data))
      const reply = await client.send_('active')
      assert.doesNotMatch(String(reply.msg), /Too many/)
    }
  }
  assert.deepEqual(errors.mock.calls.map(call => call.arguments), [])
})

test('a client that floods the server is throttled', async () => {
  const ann = await connect()
  await ann.send_('createRoom', credentials('Ann'))
  const replies = await Promise.all(Array.from({ length: 200 }, () => ann.send_('randomizeTeams')))
  assert.ok(replies.filter(reply => reply.ok).length < 60)
})

test('a player who loses their connection keeps their place', async () => {
  const [ann, bob] = [await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann'))
  await bob.send_('joinRoom', credentials('Bob'))
  await ann.send_('becomeSpymaster')
  ann.close()
  await until(() => bob.state.players[0].connected === false)

  const again = await connect()
  assert.equal((await again.send_('resume', { token: ann.token })).ok, true)
  await until(() => again.state)
  assert.equal(again.state.you.role, 'spymaster')
  assert.equal(again.state.you.nickname, 'Ann')
  await until(() => bob.state.players[0].connected)
})

test('a player who is away for longer is hidden, but gets their role back', async () => {
  await server.close()
  await start({ reconnectGrace: 0 })
  const [ann, bob] = [await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann'))
  await bob.send_('joinRoom', credentials('Bob'))
  await ann.send_('becomeSpymaster')
  ann.close()
  await until(() => bob.state.players.length === 1)
  assert.equal(await status(), '{"players":1,"rooms":1}')

  const again = await connect()
  assert.equal((await again.send_('resume', { token: ann.token })).ok, true)
  await until(() => again.state?.you.role === 'spymaster' && bob.state.players.length === 2)
})

test('a room survives when the last player leaves while others are only disconnected', async () => {
  await server.close()
  await start({ reconnectGrace: 0 })
  const [ann, bob] = [await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann'))
  await bob.send_('joinRoom', credentials('Bob'))
  ann.close()
  await until(() => bob.state.players.length === 1)
  await bob.send_('leaveRoom')
  const again = await connect()
  assert.equal((await again.send_('resume', { token: ann.token })).ok, true)
  await again.send_('leaveRoom')
  assert.equal(await status(), '{"players":0,"rooms":0}')
})

test('opening the invite link again moves the player instead of adding another', async () => {
  const [ann, bob, tab] = [await connect(), await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann', { browserId: 'a' }))
  await bob.send_('joinRoom', credentials('Bob', { browserId: 'b' }))
  await ann.send_('becomeSpymaster')
  const replaced = new Promise(resolve => ann.on('replaced', resolve))
  await tab.send_('joinRoom', credentials('Ann', { browserId: 'a' }))
  await replaced
  await until(() => tab.state)
  assert.deepEqual([tab.state.you.nickname, tab.state.you.role], ['Ann', 'spymaster'])
  assert.equal(tab.state.players.length, 2)
  assert.equal((await ann.send_('active')).ok, false)
})

test('leaving and joining again from the same browser gives the same seat back', async () => {
  const [ann, bob] = [await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann', { browserId: 'a' }))
  await bob.send_('joinRoom', credentials('Bob', { browserId: 'b' }))
  await ann.send_('becomeSpymaster')
  await ann.send_('leaveRoom')
  await until(() => bob.state.players.length === 1)
  await ann.send_('joinRoom', credentials('Zoe', { browserId: 'a' }))
  await until(() => ann.state.you.nickname === 'Zoe')
  assert.equal(ann.state.you.role, 'spymaster')
})

test('resuming in a second tab takes over from the first', async () => {
  const [ann, bob] = [await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann'))
  await bob.send_('joinRoom', credentials('Bob'))
  const replaced = new Promise(resolve => ann.on('replaced', resolve))
  const tab = await connect()
  await tab.send_('resume', { token: ann.token })
  await replaced
  assert.equal((await ann.send_('active')).ok, false, 'the first tab is out')
  ann.close()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal((await tab.send_('active')).ok, true)
  assert.deepEqual(bob.state.players.map(player => player.connected), [true, true])
})

test('an unknown session cannot be resumed', async () => {
  const ann = await connect()
  assert.deepEqual(await ann.send_('resume', { token: 'guess' }), { ok: false })
})

test('asking twice to create or join a room does no harm', async () => {
  const [ann, bob] = [await connect(), await connect()]
  const replies = await Promise.all([
    ann.send_('createRoom', credentials('Ann')), ann.send_('createRoom', credentials('Ann')),
  ])
  replies.push(await bob.send_('joinRoom', credentials('Bob')), await bob.send_('joinRoom', credentials('Bob')))
  assert.ok(replies.every(reply => reply.ok))
  await until(() => ann.state.players.length === 2)
})

test("nobody else can tell when a spymaster is choosing cards for a clue", async () => {
  const [ann, bob] = [await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann'))
  await bob.send_('joinRoom', credentials('Bob'))
  await ann.send_('becomeSpymaster')
  await bob.send_('becomeSpymaster')
  const [active, other] = ann.state.game.turn === ann.state.you.team ? [ann, bob] : [bob, ann]
  let updates = 0
  other.on('gameState', () => updates++)
  const { id, turnNumber } = active.state.game
  assert.equal((await active.send_('clickTile', { index: 3, gameId: id, turnNumber })).ok, true)
  assert.deepEqual(active.state.game.clueWords, [3])
  await other.send_('active')
  assert.equal(updates, 0)
})

test('custom words reach everyone, and late arrivals', async () => {
  const [ann, bob, cleo] = [await connect(), await connect(), await connect()]
  await ann.send_('createRoom', credentials('Ann'))
  await bob.send_('joinRoom', credentials('Bob'))
  assert.equal((await ann.send_('customWords', { text: 'cat, dog' })).ok, true)
  await cleo.send_('joinRoom', credentials('Cleo'))
  await until(() => [ann, bob, cleo].every(client => client.words?.join() === 'CAT,DOG'))
})

test('a room is kept for a while after everyone loses their connection', async () => {
  const ann = await connect()
  await ann.send_('createRoom', credentials('Ann'))
  ann.close()
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(await status(), '{"players":0,"rooms":1}')
})

test('and then closed', async () => {
  await server.close()
  await start({ emptyRoomGrace: 0 })
  const ann = await connect()
  await ann.send_('createRoom', credentials('Ann'))
  ann.close()
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(await status(), '{"players":0,"rooms":0}')
})

test('idle players are warned, then removed, unless they do something', async () => {
  await server.close()
  await start({ timeout: 3 })
  const [ann, bob] = [await connect(), await connect()]
  const events = []
  for (const event of ['afkWarning', 'afkKicked']) ann.on(event, () => events.push(event))
  bob.on('afkKicked', () => events.push('wrong player'))
  await ann.send_('createRoom', credentials('Ann'))
  await bob.send_('joinRoom', credentials('Bob'))
  const busy = setInterval(() => bob.emit('active'), 500)
  try {
    await until(() => events.includes('afkKicked'), 8000)
  } finally {
    clearInterval(busy)
  }
  assert.deepEqual(events, ['afkWarning', 'afkKicked'])
  await until(() => bob.state.players.length === 1)
})

test('updates stay fast with many words and players', async () => {
  const { Room } = require('../server/room.js')
  const { loadCardPacks } = require('../server/words.js')
  const packs = loadCardPacks(defaults.cardPacks)
  const room = new Room('Big', '', { ...defaults, defaultCardPacks: [...packs.keys()] }, packs)
  const players = Array.from({ length: 40 }, (_, i) => room.addPlayer(`P${i}`))
  room.viewFor(players[0])
  const start = performance.now()
  for (let i = 0; i < 10; i++) players.forEach(player => room.viewFor(player))
  assert.ok(performance.now() - start < 200, 'the word pool must not be rebuilt for every player')
})

test('shutting down does not wait for idle connections', async () => {
  const idle = net.connect(server.httpServer.address().port, 'localhost')
  idle.on('error', () => {})
  await new Promise(resolve => idle.on('connect', resolve))
  const ann = await connect()
  await ann.send_('createRoom', credentials('Ann'))
  const before = performance.now()
  await server.close()
  assert.ok(performance.now() - before < 2000)
})

test('http redirects to https when required', async () => {
  await server.close()
  await start({ requireHttps: true })
  const response = await fetch(url + '/', { redirect: 'manual' })
  assert.equal(response.status, 302)
  assert.match(response.headers.get('location'), /^https:/)
  assert.equal((await fetch(url + '/status', { headers: { 'x-forwarded-proto': 'https' } })).status, 200)
})

test('unusable settings are reported at startup', () => {
  assert.throws(() => createServer({ ...defaults, consensus: 'all' }), /consensus setting must be one of: single, consensus/)
  assert.throws(() => createServer({ ...defaults, defaultCardPacks: ['Nope'] }), /defaultCardPacks/)
})

// Admin page
////////////////////////////////////////////////////////////////////////////

const adminPassword = 'correct horse battery'
const asAdmin = (path, { password = adminPassword, headers = {}, ...options } = {}) => fetch(`${url}/admin${path}`, {
  redirect: 'manual', ...options, headers: { authorization: `Basic ${btoa(`me:${password}`)}`, ...headers },
})
const closeAsAdmin = room => asAdmin('/close', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ room }),
})

async function startWithAdmin(store) {
  await server.close()
  await start({ adminPassword }, store)
}

test('there is no admin page without a long password', async t => {
  assert.equal((await asAdmin('/rooms')).status, 404)
  await server.close()
  const errors = t.mock.method(console, 'error', () => {})
  await start({ adminPassword: 'short' })
  assert.equal((await asAdmin('/rooms', { password: 'short' })).status, 404)
  assert.match(errors.mock.calls[0].arguments[0], /at least 12/)
})

test('every part of the admin page needs the password, and guessing it is slow', async () => {
  await startWithAdmin()
  for (const path of ['', '/', '/admin.js', '/rooms', '/close']) {
    assert.equal((await fetch(`${url}/admin${path}`, { redirect: 'manual' })).status, 401, path)
  }
  assert.equal((await fetch(`${url}/admin/close`, { method: 'POST' })).status, 401)
  assert.equal((await asAdmin('/')).status, 200)
  assert.equal((await asAdmin('')).headers.get('location'), 'admin/')
  for (let i = 0; i < 10; i++) assert.equal((await asAdmin('/rooms', { password: `guess ${i}` })).status, 401)
  assert.equal((await asAdmin('/rooms')).status, 429)
})

test('the admin sees who is playing, but no secrets', async () => {
  await startWithAdmin()
  const ann = await connect()
  await ann.send_('createRoom', credentials('Ann', { password: 'hunter2', browserId: 'browser-of-ann' }))
  await ann.send_('becomeSpymaster')
  await until(() => ann.state.you.role === 'spymaster')
  const text = await (await asAdmin('/rooms')).text()
  const { rooms, saving } = JSON.parse(text)
  assert.equal(saving, 'off')
  assert.equal(rooms.length, 1)
  assert.equal(rooms[0].name, 'Den')
  assert.equal(rooms[0].hasPassword, true)
  assert.deepEqual(rooms[0].players, [{ nickname: 'Ann', team: 'red', role: 'spymaster', connected: true, lastActive: 0 }])
  for (const secret of ['hunter2', 'browser-of-ann', ann.token, ...boardWords(ann).map(word => `"${word}"`)]) {
    assert.ok(!text.includes(secret), secret)
  }
})

test('the admin can close a room, for good', async () => {
  const store = createFakeStore()
  await startWithAdmin(store)
  const ann = await playSaved(store)
  const closed = new Promise(resolve => ann.on('roomClosed', resolve))
  const fromAnotherSite = await asAdmin('/close', {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ room: 'Den' }),
  })
  assert.equal(fromAnotherSite.status, 400)
  assert.equal(await status(), '{"players":1,"rooms":1}')

  assert.deepEqual(await (await closeAsAdmin('Den')).json(), { ok: true })
  await closed
  assert.equal((await ann.send_('active')).ok, false)
  assert.equal((await ann.send_('resume', { token: ann.token })).ok, false)
  await until(() => savedRoom(store) === null)
  assert.deepEqual(await (await closeAsAdmin('Den')).json(), { ok: false })
  assert.equal((await ann.send_('createRoom', credentials('Ann'))).ok, true)
})

test('the admin sees saved rooms before any player is back', async () => {
  const store = createFakeStore()
  await startWithAdmin(store)
  await playSaved(store)
  await startWithAdmin(store)
  const { rooms, saving } = await (await asAdmin('/rooms')).json()
  assert.equal(saving, 'ok')
  assert.deepEqual(rooms.map(room => [room.name, room.players[0].connected]), [['Den', false]])
  store.broken = true
  for (let i = 0; i < 30 && (await (await asAdmin('/rooms')).json()).saving !== 'failing'; i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal((await (await asAdmin('/rooms')).json()).saving, 'failing')
  store.broken = false
})

// Saving games
////////////////////////////////////////////////////////////////////////////

const savedRoom = store => JSON.parse(store.values.get('clues-for-two:room:den') ?? 'null')

async function startSaving(store = createFakeStore()) {
  await server.close()
  await start({}, store)
  return store
}

// Ann is the spymaster of a room that has been saved.
async function playSaved(store) {
  const ann = await connect()
  await ann.send_('createRoom', credentials('Ann'))
  await ann.send_('becomeSpymaster')
  await until(() => savedRoom(store)?.players[0].role === 'spymaster')
  return ann
}

async function assertAnnIsBack(token, words) {
  const again = await connect()
  assert.equal((await again.send_('resume', { token })).ok, true)
  await until(() => again.state)
  assert.equal(again.state.you.role, 'spymaster')
  assert.deepEqual(again.state.game.board.map(tile => tile.word), words)
  return again
}
const boardWords = client => client.state.game.board.map(tile => tile.word)

test('games survive a restart', async () => {
  const store = await startSaving()
  const ann = await playSaved(store)
  await ann.send_('customWords', { text: 'last-second change' })
  await startSaving(store)
  assert.deepEqual(savedRoom(store).customWords, ['LAST-SECOND CHANGE'], 'closing saves everything')
  const again = await assertAnnIsBack(ann.token, boardWords(ann))
  await until(() => again.words?.[0] === 'LAST-SECOND CHANGE')
})

test('during a deploy, the new server takes over once a player connects to it', async () => {
  const store = await startSaving()
  const ann = await playSaved(store)
  const old = server
  try {
    const disconnected = new Promise(resolve => ann.on('disconnect', resolve))
    await start({}, store)
    await new Promise(resolve => setTimeout(resolve, 1500))
    assert.equal(ann.connected, true, 'the old server keeps going until then')
    await ann.send_('customWords', { text: 'late' })

    const again = await assertAnnIsBack(ann.token, boardWords(ann))
    assert.notEqual(await disconnected, 'io server disconnect', 'or browsers would not reconnect by themselves')
    await until(() => again.words?.[0] === 'LATE')

    // The old server leaves the game alone from now on, even if someone gets there.
    const newUrl = url
    url = `http://localhost:${old.httpServer.address().port}`
    const stray = await connect()
    await new Promise(resolve => stray.on('disconnect', resolve))
    url = newUrl
    await new Promise(resolve => setTimeout(resolve, 1200))
    assert.equal(again.connected, true)
    await again.send_('customWords', { text: 'newest' })
    await until(() => savedRoom(store).customWords[0] === 'NEWEST')
  } finally {
    await old.close()
  }
  assert.equal(savedRoom(store).customWords[0], 'NEWEST')
})

test('closed rooms are not saved any longer', async () => {
  const store = await startSaving()
  const ann = await playSaved(store)
  await ann.send_('leaveRoom')
  await until(() => savedRoom(store) === null)
})

test('games go on while the store is down, and are saved again afterwards', async t => {
  t.mock.method(console, 'error', () => {})
  const store = createFakeStore()
  store.broken = true
  await startSaving(store)
  const ann = await connect()
  assert.equal((await ann.send_('createRoom', credentials('Ann'))).ok, true)
  store.broken = false
  await until(() => savedRoom(store))
  store.values.clear()    // it restarted, and lost everything
  await until(() => savedRoom(store))
})

test('a saved room that is damaged does not affect the others', async t => {
  t.mock.method(console, 'error', () => {})
  const store = await startSaving()
  const ann = await playSaved(store)
  await server.close()
  store.values.set('clues-for-two:room:bad', '{oops')
  store.values.set('clues-for-two:room:worse', '{"format":1}')
  await start({}, store)
  await assertAnnIsBack(ann.token, boardWords(ann))
})
