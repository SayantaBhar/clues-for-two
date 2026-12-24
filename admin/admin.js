import { $, el } from '../js/ui.js'

const REFRESH_INTERVAL = 5000

const capitalize = text => text[0].toUpperCase() + text.slice(1)
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`

function ago(seconds) {
  if (seconds < 90) return 'just now'
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min ago`
  return `${plural(Math.round(seconds / 3600), 'hour')} ago`
}

const SAVING = {
  ok: 'Games are being saved, so they survive a restart.',
  failing: "Games aren't being saved right now: the connection to the store isn't working.",
  off: "Games aren't saved, so a restart ends them. Set REDIS_URL to save them.",
}

function describePlayer({ nickname, team, role, connected, lastActive }) {
  const place = role === 'spymaster' ? `${capitalize(team)}, spymaster` : capitalize(team)
  return el('li', {},
    el('strong', {}, nickname), ` ${place}`,
    el('div', { className: 'note' }, `${connected ? 'Connected' : 'Not connected'}, last active ${ago(lastActive)}`))
}

function describeRoom({ name, hasPassword, turn, lastActive, players }) {
  const connected = players.filter(player => player.connected).length
  const details = [
    `${connected} of ${players.length} connected`,
    turn ? `${capitalize(turn)}'s turn` : 'Game over',
    `last active ${ago(lastActive)}`,
    hasPassword ? 'has a password' : 'no password',
  ]
  return el('li', { className: 'room' },
    el('div', {}, el('h2', {}, name), el('p', { className: 'note' }, details.join(' · '))),
    el('ul', { className: 'players' }, ...players.map(describePlayer)),
    el('button', { className: 'button small', data: { room: name }, 'aria-label': `Close ${name}` }, 'Close room'))
}

function render({ rooms, saving, uptime }) {
  const players = rooms.flatMap(room => room.players).filter(player => player.connected).length
  $('#summary').textContent = `${plural(rooms.length, 'room')}, ${plural(players, 'player')} connected. Server started ${ago(uptime)}.`
  $('#saving').textContent = SAVING[saving]
  const focused = document.activeElement.dataset.room
  $('#rooms').replaceChildren(...rooms.map(describeRoom))
  if (focused !== undefined) [...document.querySelectorAll('#rooms button')].find(button => button.dataset.room === focused)?.focus()
}

async function request(path, options) {
  const response = await fetch(path, options)
  if (!response.ok) throw new Error(await response.text())
  return response.json()
}

async function refresh() {
  try {
    render(await request('rooms'))
    $('#problem').textContent = ''
  } catch (e) {
    $('#problem').textContent = `This page may be out of date. ${e.message}`
  }
}

$('#rooms').addEventListener('click', async e => {
  const { room } = e.target.dataset
  if (room === undefined || !confirm(`Close "${room}"? This ends the game for everyone in it, and can't be undone.`)) return
  try {
    await request('close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room }),
    })
    await refresh()
  } catch (e) {
    $('#problem').textContent = `Couldn't close the room. ${e.message}`
  }
})

refresh()
setInterval(() => { if (!document.hidden) refresh() }, REFRESH_INTERVAL)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
