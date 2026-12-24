import { $, announce, closeDialogs, setUpDialogs, showConnectionLost, showMessage, toast } from './ui.js'
import { deviceStorage, tabStorage } from './storage.js'
import { hideNewClue, showNewClue } from './new-clue.js'
import { notify, setUpNotifications } from './notifications.js'
import {
  buildBoard, clueText, describeTurn, forgetTextWidths, isMyTurnToClue, render, renderTimer, teamName,
} from './render.js'

const NICKNAME_KEY = 'clues-for-two.nickname'
const BROWSER_KEY = 'clues-for-two.browser'
const SESSION_KEY = 'clues-for-two.session'
const REPLY_TIMEOUT = 10000
const ACTIVE_INTERVAL = 60000

// The game may be hosted in a subdirectory.
const socket = io({ path: new URL('socket.io', document.baseURI).pathname })

let state = null          // the latest gameState from the server, or null in the lobby
let turnDeadline = null   // when the turn timer runs out, in performance.now() time
let unsavedWords = null   // custom words that haven't reached the server yet

// Sends a message, showing any error. Resolves to the server's reply, or to
// { ok: false, noReply: true } if there was none, which doesn't mean that the
// message didn't arrive.
async function send(event, data = {}) {
  let reply = { ok: false, noReply: true }
  try {
    if (socket.connected) reply = await socket.timeout(REPLY_TIMEOUT).emitWithAck(event, data)
  } catch (e) {
    // Timed out.
  }
  if (reply.noReply && socket.connected) toast('The server is slow to answer.')
  if (reply.msg && !reply.field) toast(reply.msg)
  return reply
}

// Sessions
////////////////////////////////////////////////////////////////////////////
// The session is kept per tab, so a reload or a lost connection puts you back
// where you were.

let session = tabStorage.get(SESSION_KEY)     // { token, nickname, room, password }
let requested = null                          // what we last asked to join
let replaced = false                          // another tab took over the session

function saveSession(next) {
  session = next
  if (next) tabStorage.set(SESSION_KEY, next)
  else tabStorage.remove(SESSION_KEY)
}

// Identifies this browser, not the person. See addPlayer in server/room.js.
function browserId() {
  let id = deviceStorage.get(BROWSER_KEY)
  if (typeof id !== 'string') {
    id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('')
    deviceStorage.set(BROWSER_KEY, id)
  }
  return id
}

function readFragment() {
  const params = new URLSearchParams(window.location.hash.slice(1))
  return { room: params.get('room') || '', password: params.get('password') || '' }
}

function inviteLink() {
  const { room, password } = session
  const fragment = `room=${encodeURIComponent(room)}${password ? `&password=${encodeURIComponent(password)}` : ''}`
  return new URL(`#${fragment}`, window.location.href).href
}

async function enterRoom(event, credentials) {
  requested = credentials
  const reply = await send(event, { ...credentials, browserId: browserId() })
  if (!reply.noReply && requested === credentials) requested = null
  return reply
}

// Sent whenever the server gives us a seat.
socket.on('session', ({ token, room }) => {
  const credentials = [requested, session].find(known => known?.room.toLowerCase() === room.toLowerCase())
  saveSession({ ...credentials, room, token })
  requested = null
  history.replaceState(null, '', inviteLink())
  if (unsavedWords !== null) saveCustomWords()
})

socket.on('connect', async () => {
  failedAttempts = 0
  showConnectionLost(false)
  const invited = readFragment().room
  if (!session || (!state && invited && invited !== session.room)) {
    saveSession(null)
    if (!state) showLobby()
    return
  }

  const connection = socket.id
  let reply
  do {
    reply = await send('resume', { token: session.token })
  } while (reply.noReply && socket.id === connection)
  if (reply.ok || reply.noReply) return

  // Our seat is gone, but the room may still be there.
  const { nickname, room, password } = session
  reply = await enterRoom('joinRoom', { nickname, room, password })
  if (!reply.ok && !reply.noReply) {
    const wasPlaying = state !== null
    saveSession(null)
    showLobby(wasPlaying ? 'That room has closed. You can create it again.' : '')
  }
})

let failedAttempts = 0
function connectionLost() {
  failedAttempts++
  $('#connection-hint').hidden = failedAttempts < 4
  showConnectionLost(true)
}
socket.on('disconnect', () => {
  if (!replaced) connectionLost()
})
socket.on('connect_error', () => {
  connectionLost()
  if (!state && !session) showLobby()
})

// Skips the wait until the next automatic attempt.
function reconnectNow() {
  if (!replaced && !socket.connected) socket.disconnect().connect()
}
$('#reconnect').addEventListener('click', reconnectNow)
// Phones drop the connection while the screen is off.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) reconnectNow()
})

socket.on('replaced', async () => {
  replaced = true
  socket.disconnect()
  closeDialogs()
  while (!await showMessage('You continued this game in another tab.', { ok: 'Use this tab instead' }));
  window.location.reload()
})

// Lobby
////////////////////////////////////////////////////////////////////////////

function showLobby(error = '') {
  const wasPlaying = state !== null
  state = null
  turnDeadline = null
  unsavedWords = null
  document.title = 'Clues For Two'
  document.body.dataset.view = 'lobby'
  delete document.body.dataset.team
  document.body.classList.remove('your-move')
  hideNewClue()
  if (wasPlaying) closeDialogs()
  showJoinError({ msg: error })
  const firstEmpty = [$('#nickname'), $('#room')].find(input => !input.value)
  if (firstEmpty) firstEmpty.focus()
}

function showJoinError({ msg = '', field = null }) {
  $('#join-error').textContent = msg
  for (const input of $('#join-form').querySelectorAll('input')) {
    input.setAttribute('aria-invalid', input.name === field)
  }
  if (field) $('#join-form')[field].focus()
}

function fillInFromLink() {
  const { room, password } = readFragment()
  $('#room').value = room
  $('#password').value = password
}

$('#join-form').addEventListener('submit', async e => {
  e.preventDefault()
  const credentials = {
    nickname: $('#nickname').value.trim(),
    room: $('#room').value.trim(),
    password: $('#password').value.trim(),
  }
  deviceStorage.set(NICKNAME_KEY, credentials.nickname)
  if (!socket.connected) return showJoinError({ msg: "Can't reach the server. Check your connection and try again." })
  const reply = await enterRoom(e.submitter?.value || 'joinRoom', credentials)
  if (state) return
  showJoinError({ msg: reply.msg || (reply.noReply ? 'The server is slow to answer. Try again.' : ''), field: reply.field })
})

const savedNickname = deviceStorage.get(NICKNAME_KEY)
$('#nickname').value = typeof savedNickname === 'string' ? savedNickname : ''
fillInFromLink()

// Someone opened an invite link in this tab.
window.addEventListener('hashchange', async () => {
  const { room, password } = readFragment()
  if (!state) return fillInFromLink()
  if (!room || room.toLowerCase() === state.room.name.toLowerCase()) return
  if (await showMessage(`Leave ${state.room.name} and join ${room}?`, { ok: 'Join', cancel: 'Stay here' })) {
    const { ok, msg } = await enterRoom('joinRoom', { nickname: session.nickname, room, password })
    if (!ok) toast(msg || "Can't reach the server. Open the invite link again in a moment.")
  }
  if (session) history.replaceState(null, '', inviteLink())
})

// Updates from the server
////////////////////////////////////////////////////////////////////////////

socket.on('gameState', next => {
  if (!session) return    // sent before the server knew that we left
  const previous = state?.room.name === next.room.name ? state : null
  state = next
  turnDeadline = next.timeLeft === null ? null : performance.now() + next.timeLeft

  const entering = document.body.dataset.view !== 'game'
  document.body.dataset.view = 'game'
  if (isMyTurnToClue(next) && !(previous && isMyTurnToClue(previous))) $('#clue-form').reset()
  render(next, previous)
  renderTimer(turnDeadline, next.room.timerSeconds)
  if (entering) $('#turn-headline').focus({ preventScroll: true })
  if (previous) announceChanges(next, previous)
  else hideNewClue()
})

function announceChanges(next, previous) {
  const { status, headline, detail } = describeTurn(next)
  const before = describeTurn(previous)
  const flipped = next.game.id === previous.game.id
    ? next.game.log.slice(previous.game.log.length).filter(entry => entry.event === 'flip') : []
  const results = flipped.map(({ word, type }) =>
    `${word}: ${{ neutral: 'bystander', death: 'assassin' }[type] || `${next.teams[type].name} agent`}.`)
  if (headline !== before.headline || status !== before.status) results.push(`${status}: ${headline}. ${detail}`)
  if (results.length > 0) announce(results.join(' '))

  const { game } = next
  // We may have missed a change of turns, if we lost the connection in between.
  const sameTurn = previous.game.id === game.id && previous.game.turnNumber === game.turnNumber
  const isNewClue = game.clue && !game.over && !(sameTurn && previous.game.clue)
  const newClueTitle = `New clue for ${teamName(next, game.turn)}`
  if (isNewClue) showNewClue({ team: game.turn, title: newClueTitle, text: clueText(game.clue) })
  else if (!game.clue || game.over) hideNewClue()

  if (isMyTurnToClue(next) && !isMyTurnToClue(previous)) {
    notify("It's your turn to give a clue.")
  } else if (isNewClue && !(sameTurn && isMyTurnToClue(previous))) {
    notify(`${newClueTitle}: ${clueText(game.clue)}`)
  } else if (game.over && !previous.game.over) {
    notify(`${headline} ${detail}`)
  }
}

setInterval(() => {
  if (state && turnDeadline !== null) renderTimer(turnDeadline, state.room.timerSeconds)
}, 250)

socket.on('serverMessage', ({ msg }) => showMessage(msg))

socket.on('afkWarning', async () => {
  const answer = await showMessage('Are you still here? You will be removed from the room soon.', { ok: "I'm here" })
  if (answer !== null) send('active')
})

// Following along counts as being here, even if teammates do all the tapping.
let lastActive = -Infinity
for (const event of ['pointermove', 'pointerdown', 'keydown', 'wheel']) {
  document.addEventListener(event, () => {
    if (!state || !socket.connected || performance.now() - lastActive < ACTIVE_INTERVAL) return
    lastActive = performance.now()
    socket.emit('active')
  }, { passive: true })
}

function removed(reason) {
  saveSession(null)
  showLobby()
  showMessage(reason)
}
socket.on('afkKicked', () => removed('You were removed from the room because you were away.'))
socket.on('roomClosed', () => removed('This room was closed by the person who runs the site.'))

// Playing
////////////////////////////////////////////////////////////////////////////

// What we are looking at, so that the server can ignore moves that were meant
// for a turn that has just ended.
const currentTurn = () => ({ gameId: state.game.id, turnNumber: state.game.turnNumber })

buildBoard(index => {
  const { game } = state
  if (!game.over && !game.board[index].flipped) send('clickTile', { index, ...currentTurn() })
})

$('#clue-form').addEventListener('submit', async e => {
  e.preventDefault()
  const { ok } = await send('declareClue', { word: $('#clue-word').value.toUpperCase(), count: $('#clue-count').value })
  if (!ok) (($('#clue-word').value.trim() && !$('#clue-count').value) ? $('#clue-count') : $('#clue-word')).focus()
})

$('#end-turn').addEventListener('click', () => send('endTurn', currentTurn()))

$('#new-game').addEventListener('click', async () => {
  const { id, over } = state.game
  if (over || await showMessage('Start a new game? This one will be lost.', { ok: 'New game', cancel: 'Keep playing' })) {
    send('newGame', { gameId: id })
  }
})

document.querySelectorAll('#teams .team').forEach(team => {
  team.querySelector('.join').addEventListener('click', () => send('joinTeam', { team: team.dataset.team }))
  team.querySelector('.become-spymaster').addEventListener('click', async e => {
    // This button appears where the Join button was, so ignore a double click.
    if (e.detail > 1) return
    const question = "Become your team's spymaster? You'll see who is behind every card, and can't guess until the next game."
    if (await showMessage(question, { ok: 'Show me the key', cancel: 'Cancel' })) send('becomeSpymaster')
  })
})
$('#observe').addEventListener('click', () => send('joinTeam', { team: 'observers' }))
$('#randomize').addEventListener('click', async () => {
  if (await showMessage('Shuffle everyone into new teams? Spymasters stay where they are.', { ok: 'Shuffle', cancel: 'Cancel' })) {
    send('randomizeTeams')
  }
})

$('#leave').addEventListener('click', async () => {
  await send('leaveRoom')
  saveSession(null)
  showLobby()
})

$('#invite').addEventListener('click', async () => {
  const link = inviteLink()
  try {
    await navigator.clipboard.writeText(link)
    toast('Invite link copied. Anyone with it can join.')
  } catch (e) {
    // The clipboard is only available over HTTPS, and with permission.
    showMessage('Share this link to invite people:', { ok: 'Done', value: link })
  }
})

// Settings
////////////////////////////////////////////////////////////////////////////

// If the server refuses a change, put the control back.
async function changeSetting(event, data) {
  const reply = await send(event, data)
  if (!reply.ok && state) render(state, state)
}

$('#timer-length').addEventListener('change', async e => {
  const { value } = e.target
  if (value === 'off') return changeSetting('switchMode', { mode: 'casual' })
  await send('setTimer', { seconds: Number(value) })
  changeSetting('switchMode', { mode: 'timed' })
})
$('#consensus').addEventListener('change', e => changeSetting('switchConsensus', { consensus: e.target.value }))
$('#difficulty').addEventListener('change', e => changeSetting('switchDifficulty', { difficulty: e.target.value }))
$('#pack-list').addEventListener('change', e => changeSetting('changeCards', { pack: e.target.value }))
$('#colors').addEventListener('click', e => {
  const swatch = e.target.closest('.swatch')
  if (swatch) send('colorChange', { team: swatch.parentElement.dataset.team, name: swatch.value })
})
$('#reset-score').addEventListener('click', async () => {
  if (await showMessage('Reset wins to 0–0?', { ok: 'Reset', cancel: 'Cancel' })) send('resetScoreboard')
})

async function saveCustomWords() {
  const text = unsavedWords
  const { noReply } = await send('customWords', { text })
  if (!noReply && unsavedWords === text) unsavedWords = null
}
$('#custom-words').addEventListener('change', e => {
  unsavedWords = e.target.value
  saveCustomWords()
})
socket.on('customWords', ({ words, savedBy }) => {
  if (savedBy === state?.you.id) unsavedWords = null
  $('#custom-words-saved').textContent = words.length === 1 ? '1 word saved.' : `${words.length} words saved.`
  if (unsavedWords === null && document.activeElement !== $('#custom-words')) $('#custom-words').value = words.join('\n')
})

setUpDialogs()
setUpNotifications()

document.fonts.ready.then(() => {
  forgetTextWidths()
  if (state) render(state, state)
})
