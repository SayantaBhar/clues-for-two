const http = require('http')
const path = require('path')
const express = require('express')
const { Server } = require('socket.io')
const { Room, ROOM_OPTIONS } = require('./room.js')
const { loadCardPacks } = require('./words.js')
const { BOARD_SIZE } = require('./game.js')
const { createKeeper } = require('./keeper.js')
const { createAdmin } = require('./admin.js')

const PUBLIC_DIR = path.join(__dirname, '..', 'public')
const MAX_NICKNAME_LENGTH = 16
const MAX_ROOM_LENGTH = 20
const MAX_PASSWORD_LENGTH = 40
const MAX_MESSAGE_BYTES = 512 * 1024    // room for a long custom word list
const MAX_BROWSER_ID_LENGTH = 64
const MAX_ROOMS = 500
const AFK_WARNING_SECONDS = 300

// Each client may send a burst of messages, refilled steadily.
const MESSAGE_BURST = 40
const MESSAGES_PER_SECOND = 15

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "connect-src 'self' ws: wss:",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ')

// store is optional, see store.js. Without it, a restart ends every game.
function createServer(settings, { log = console.log, store = null } = {}) {
  const cardPacks = loadCardPacks([...settings.cardPacks, ...settings.additionalCardPacks])
  const defaultWords = new Set(settings.defaultCardPacks.flatMap(name => cardPacks.get(name) || []))
  if (defaultWords.size < BOARD_SIZE) {
    throw new Error(`defaultCardPacks must name card packs with at least ${BOARD_SIZE} words in total`)
  }
  for (const [option, values] of Object.entries(ROOM_OPTIONS)) {
    if (!values.includes(settings[option])) {
      throw new Error(`The ${option} setting must be one of: ${values.join(', ')}`)
    }
  }

  const rooms = new Map()     // lower case room name -> Room
  const sessions = new Map()  // player token -> { room, player, socket }, for everyone with a seat
                              // socket is null for players who haven't returned since a restart

  const connectedPlayers = () => [...sessions.values()].filter(({ player }) => player.connected).length
  const logStats = message => log(`[R:${rooms.size} P:${connectedPlayers()}] ${message}`)

  // Web server
  ////////////////////////////////////////////////////////////////////////////

  const app = express()
  app.disable('x-powered-by')

  app.use((req, res, next) => {
    if (settings.requireHttps && req.header('x-forwarded-proto') !== 'https') {
      return res.redirect(`https://${req.header('host')}${req.url}`)
    }
    res.set({
      'Content-Security-Policy': CONTENT_SECURITY_POLICY,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    })
    next()
  })
  app.use(express.static(PUBLIC_DIR))

  // redeploy.sh compares this response literally.
  app.get('/status', (req, res) => {
    res.send({ players: connectedPlayers(), rooms: rooms.size })
  })

  const admin = createAdmin(settings.adminPassword, {
    async getStatus() {
      if (!hosting && !await becomeHost()) return null
      return {
        rooms: [...rooms.values()].map(room => room.describeForAdmin()),
        saving: !keeper ? 'off' : savingFailed ? 'failing' : 'ok',
        uptime: Math.round(process.uptime()),
      }
    },
    closeRoom(name) {
      const room = rooms.get(name.toLowerCase())
      if (!room) return false
      room.players.map(player => sessions.get(player.token)).forEach(session => {
        if (session?.socket?.data.session !== session) return
        session.socket.data.session = null
        session.socket.emit('roomClosed')
      })
      closeRoom(room)
      return true
    },
  })
  if (admin) app.use('/admin', admin)

  const httpServer = http.createServer(app)
  const io = new Server(httpServer, { maxHttpBufferSize: MAX_MESSAGE_BYTES })

  // Rooms and sessions
  ////////////////////////////////////////////////////////////////////////////

  function sendState({ room, player, socket }) {
    unsaved.add(room)
    if (player.connected) socket.emit('gameState', room.viewFor(player))
  }

  function updateRoom({ room }) {
    room.players.forEach(player => sendState(sessions.get(player.token)))
  }

  function logPlayer({ room, player }, action) {
    logStats(`${JSON.stringify(player.nickname)} ${action} ${JSON.stringify(room.name)} (${room.present.length})`)
  }

  // Seats a player at this socket and sends them everything they need. If they
  // were still playing in another tab, this one takes over.
  function takeSeat(socket, session) {
    const previousSocket = session.socket
    if (previousSocket && previousSocket !== socket && previousSocket.data.session === session) {
      previousSocket.data.session = null
      previousSocket.emit('replaced')
    }
    session.socket = socket
    socket.data.session = session
    // An event rather than part of the reply, so that it isn't lost if the
    // client has stopped waiting for the reply.
    socket.emit('session', { token: session.player.token, room: session.room.name })
    socket.emit('customWords', { words: session.room.customWords })
    updateRoom(session)
    return { ok: true }
  }

  function newSession(socket, room, player) {
    const session = { room, player, socket }
    sessions.set(player.token, session)
    return session
  }

  function leaveRoom(session, action) {
    const { room, player, socket } = session
    room.leave(player, { quit: true })
    if (socket.data.session === session) socket.data.session = null
    logPlayer(session, action)
    // Those who merely lost their connection may still return, see sweep().
    if (room.players.every(player => player.quit)) closeRoom(room)
    else updateRoom(session)
  }

  function closeRoom(room) {
    rooms.delete(room.name.toLowerCase())
    room.players.forEach(player => sessions.delete(player.token))
    unsaved.add(room)
    logStats(`CLOSED ${JSON.stringify(room.name)}`)
  }

  const isDeserted = room => room.players.every(player => !player.connected)

  // Saving games
  ////////////////////////////////////////////////////////////////////////////
  // With a store, this server only hosts games once a player connects to it.
  // Until then, another server may still be hosting them. See keeper.js.

  const keeper = store && createKeeper(store)
  const unsaved = new Set()       // rooms that changed or closed since they were last saved
  let hosting = !keeper
  let closing = false
  let replaced = false            // a newer server took over
  let handover = null             // the promise of a startHosting or stopHosting that is going on
  let checking = false
  let savingFailed = false

  // Resolves to whether this server is the host. Stray connections to a server
  // that was replaced must not take the games away from the new one.
  async function becomeHost() {
    await handover
    if (!hosting && !closing) await startHosting()
    return hosting
  }

  function startHosting() {
    handover ??= (async () => {
      try {
        const saved = await keeper.takeOver({ onlyIfFree: replaced })
        if (!saved) return
        saved.forEach(restoreRoom)
        logStats('RESTORED SAVED ROOMS')
      } catch (e) {
        if (replaced) return
        console.error('Starting without the saved games:', e.message)
      }
      hosting = true
      replaced = false
    })().finally(() => { handover = null })
    return handover
  }

  function restoreRoom(saved) {
    try {
      const room = Room.restore(saved, settings, cardPacks)
      if (!room) return
      rooms.set(room.name.toLowerCase(), room)
      room.players.forEach(player => sessions.set(player.token, { room, player, socket: null }))
    } catch (e) {
      console.error('Skipping a saved room that cannot be restored:', e)
    }
  }

  async function saveRooms() {
    for (const room of [...unsaved]) {
      const key = room.name.toLowerCase()
      unsaved.delete(room)
      try {
        if (rooms.has(key)) await keeper.saveRoom(key, rooms.get(key))
        else await keeper.deleteRoom(key)
      } catch (e) {
        unsaved.add(room)
        throw e
      }
    }
  }

  // Everyone is disconnected, and reconnects to the server that is next.
  function stopHosting() {
    hosting = false
    handover ??= (async () => {
      io.sockets.sockets.forEach(socket => {
        socket.data.session = null
        socket.conn.close()
      })
      try {
        await saveRooms()
        await keeper.release()
      } catch (e) {
        console.error('Could not save all games:', e.message)
      }
      httpServer.closeIdleConnections()   // so that browsers don't use them to reconnect
      unsaved.clear()
      rooms.clear()
      sessions.clear()
    })().finally(() => { handover = null })
    return handover
  }

  async function keepSaving() {
    if (!hosting || checking) return
    checking = true
    try {
      const status = await keeper.check()
      if (!hosting) return
      if (status === 'replaced') {
        replaced = true
        return await stopHosting()
      }
      if (status === 'reset') rooms.forEach(room => unsaved.add(room))
      await saveRooms()
      savingFailed = false
    } catch (e) {
      // The store reports its own problems. Try again next time.
      savingFailed = true
    } finally {
      checking = false
    }
  }

  // Messages from clients
  ////////////////////////////////////////////////////////////////////////////

  io.on('connection', socket => {
    if (!hosting) becomeHost().then(isHost => { if (!isHost) socket.conn.close() })

    let allowance = MESSAGE_BURST
    let allowanceUpdatedAt = Date.now()
    function overLimit() {
      const now = Date.now()
      allowance = Math.min(MESSAGE_BURST, allowance + (now - allowanceUpdatedAt) / 1000 * MESSAGES_PER_SECOND)
      allowanceUpdatedAt = now
      if (allowance < 1) return true
      allowance--
      return false
    }

    // handler(data) returns the reply for the client. Clients can send
    // anything, so a handler that throws must not take the server down.
    function on(event, handler) {
      socket.on(event, async (...args) => {
        const reply = typeof args.at(-1) === 'function' ? args.pop() : () => {}
        const data = args[0] && typeof args[0] === 'object' ? args[0] : {}
        if (overLimit()) return reply({ ok: false, msg: 'Too many requests, slow down a little.' })
        if (!hosting && (!await becomeHost() || !socket.connected)) return
        try {
          reply(handler(data))
        } catch (e) {
          console.error(`Error handling "${event}":`, e)
          reply({ ok: false, msg: 'Something went wrong on the server.' })
        }
      })
    }

    // For messages that only make sense inside a room.
    // handler(room, player, data) returns what the Room method returned.
    // sendUpdate(session) tells everyone who should know about the change.
    function onAction(event, handler, sendUpdate = updateRoom) {
      on(event, data => {
        const session = socket.data.session
        if (!session) return { ok: false, msg: 'You are not in a room.' }
        const { room, player } = session
        player.lastActiveAt = Date.now()
        player.afkWarned = false
        const result = handler(room, player, data)
        if (typeof result === 'string') return { ok: false, msg: result }
        if (result) sendUpdate(session)
        return { ok: result }
      })
    }

    function readCredentials(data) {
      const text = (value, maxLength) => typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
      return {
        nickname: text(data.nickname, MAX_NICKNAME_LENGTH),
        roomName: text(data.room, MAX_ROOM_LENGTH),
        password: text(data.password, MAX_PASSWORD_LENGTH),
        browserId: text(data.browserId, MAX_BROWSER_ID_LENGTH) || null,
      }
    }

    on('createRoom', data => {
      const { nickname, roomName, password, browserId } = readCredentials(data)
      if (!nickname) return { ok: false, field: 'nickname', msg: 'Enter a nickname.' }
      if (!roomName) return { ok: false, field: 'room', msg: 'Enter a room name.' }
      const existing = rooms.get(roomName.toLowerCase())
      if (existing) {
        // Pressing the button twice.
        if (socket.data.session?.room === existing) return { ok: true }
        return { ok: false, field: 'room', msg: 'That room already exists. Join it, or pick another name.' }
      }
      if (rooms.size >= MAX_ROOMS) {
        const deserted = [...rooms.values()].find(isDeserted)
        if (!deserted) return { ok: false, msg: 'The server is full. Try again later.' }
        closeRoom(deserted)
      }
      if (socket.data.session) leaveRoom(socket.data.session, 'LEFT')
      const room = new Room(roomName, password, settings, cardPacks)
      rooms.set(roomName.toLowerCase(), room)
      const session = newSession(socket, room, room.addPlayer(nickname, browserId))
      logPlayer(session, 'CREATED')
      return takeSeat(socket, session)
    })

    on('joinRoom', data => {
      const { nickname, roomName, password, browserId } = readCredentials(data)
      if (!nickname) return { ok: false, field: 'nickname', msg: 'Enter a nickname.' }
      if (!roomName) return { ok: false, field: 'room', msg: 'Enter a room name.' }
      const room = rooms.get(roomName.toLowerCase())
      if (!room) {
        return { ok: false, field: 'room', msg: 'There is no room with that name. Check the spelling, or create it.' }
      }
      if (room.password !== password) return { ok: false, field: 'password', msg: 'Wrong password.' }
      if (socket.data.session?.room === room) return { ok: true }    // pressing the button twice

      const seat = room.seatOf(browserId)
      if (seat) room.comeBack(seat, nickname)
      const player = seat || room.addPlayer(nickname, browserId)
      if (!player) return { ok: false, msg: 'This room is full.' }
      if (socket.data.session) leaveRoom(socket.data.session, 'LEFT')
      const session = sessions.get(player.token) || newSession(socket, room, player)
      logPlayer(session, seat ? 'CAME BACK TO' : 'JOINED')
      return takeSeat(socket, session)
    })

    // Pick up where a player left off after a reload or a lost connection,
    // however long that took, as long as the room exists.
    on('resume', data => {
      const session = sessions.get(data.token)
      if (!session?.room.players.includes(session.player)) return { ok: false }
      const current = socket.data.session
      if (current) return { ok: current === session }
      session.room.comeBack(session.player)
      logPlayer(session, 'CAME BACK TO')
      return takeSeat(socket, session)
    })

    on('leaveRoom', () => {
      if (socket.data.session) leaveRoom(socket.data.session, 'LEFT')
      return { ok: true }
    })

    // The player keeps their place for a while, see sweep().
    socket.on('disconnect', () => {
      const session = socket.data.session
      if (!session) return
      session.room.disconnect(session.player)
      logPlayer(session, 'DISCONNECTED FROM')
      updateRoom(session)
    })

    onAction('active', () => true, () => {})
    onAction('joinTeam', (room, player, { team }) => room.joinTeam(player, team))
    onAction('becomeSpymaster', (room, player) => room.becomeSpymaster(player))
    onAction('randomizeTeams', (room, player) => room.randomizeTeams(player))
    onAction('resetScoreboard', (room, player) => room.resetScore(player))
    onAction('switchDifficulty', (room, player, { difficulty }) => room.setDifficulty(player, difficulty))
    onAction('switchMode', (room, player, { mode }) => room.setMode(player, mode))
    onAction('switchConsensus', (room, player, { consensus }) => room.setConsensus(player, consensus))
    onAction('setTimer', (room, player, { seconds }) => room.setTimer(player, seconds))
    onAction('colorChange', (room, player, { team, name }) => room.setColor(player, team, name))
    onAction('changeCards', (room, player, { pack }) => room.togglePack(player, pack))
    onAction('customWords', (room, player, { text }) => room.setCustomWords(player, text), session => {
      const { room } = session
      room.players.filter(player => player.connected).forEach(player => {
        sessions.get(player.token).socket.emit('customWords', { words: room.customWords, savedBy: session.player.id })
      })
      updateRoom(session)
    })
    onAction('newGame', (room, player, { gameId }) => room.newGame(player, gameId))
    onAction('declareClue', (room, player, { word, count }) => room.declareClue(player, word, count))
    onAction('endTurn', (room, player, { gameId, turnNumber }) => room.endTurn(player, gameId, turnNumber))
    onAction('clickTile', (room, player, { index, gameId, turnNumber }) => room.clickTile(player, index, gameId, turnNumber),
      // Don't even hint to other players that the spymaster is choosing words.
      session => session.player.role === 'spymaster' ? sendState(session) : updateRoom(session))
  })

  // Housekeeping
  ////////////////////////////////////////////////////////////////////////////

  function sweep() {
    const now = Date.now()
    rooms.forEach(room => {
      if (room.tick()) updateRoom({ room })
      const lastSeen = Math.max(...room.players.map(player => player.disconnectedAt))
      if (isDeserted(room) && now - lastSeen > settings.emptyRoomGrace * 1000) closeRoom(room)
    })
    sessions.forEach(session => {
      const { room, player, socket } = session
      if (!room.players.includes(player)) sessions.delete(player.token)   // the seat was given up
      if (player.away) return
      if (!player.connected) {
        if (now - player.disconnectedAt > settings.reconnectGrace * 1000) {
          room.leave(player)
          logPlayer(session, 'TIMED OUT FROM')
          updateRoom(session)
        }
        return
      }
      const secondsLeft = settings.timeout - (now - player.lastActiveAt) / 1000
      if (secondsLeft < 0) {
        socket.emit('afkKicked')
        leaveRoom(session, 'AFK KICKED FROM')
      } else if (secondsLeft < AFK_WARNING_SECONDS && !player.afkWarned) {
        player.afkWarned = true
        socket.emit('afkWarning')
      }
    })
  }
  const sweepInterval = setInterval(() => {
    if (hosting) sweep()
    if (keeper) keepSaving()
  }, 1000)

  function announce(msg) {
    io.emit('serverMessage', { msg })
  }

  async function close() {
    closing = true
    clearInterval(sweepInterval)
    if (keeper) {
      await handover
      if (hosting) await stopHosting()
      keeper.close()
    }
    return new Promise(resolve => {
      io.close(resolve)
      // Otherwise an idle connection could keep the server from ever closing.
      httpServer.closeAllConnections()
    })
  }

  return { httpServer, announce, close }
}

module.exports = { createServer }
