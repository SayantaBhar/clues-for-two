import { $, el, setData } from './ui.js'

const TEAMS = ['red', 'blue']
const MAX_MARKS = 3
const TYPE_NAMES = { neutral: 'bystander', death: 'assassin' }

const capitalize = text => text.charAt(0).toUpperCase() + text.slice(1)
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
const countText = count => count === 'unlimited' ? '∞' : count
export const clueText = clue => [clue.word, countText(clue.count)].filter(Boolean).join(' ')
export const teamName = (state, team) => capitalize(state.teams[team].name)

export const isMyTurnToClue = ({ you, game }) =>
  !game.over && !game.clue && you.role === 'spymaster' && you.team === game.turn
export const isMyTurnToGuess = ({ you, game }) =>
  game.canGuess && you.role === 'guesser' && you.team === game.turn

// The players whose votes count, see guessers() in server/room.js.
const guessers = ({ players, game }) =>
  players.filter(player => player.team === game.turn && player.role === 'guesser' && player.connected)

// Set up once
////////////////////////////////////////////////////////////////////////////

export function buildBoard(onClick) {
  const tiles = Array.from({ length: 25 }, (_, index) => {
    const tile = el('button', { className: 'tile patterned', type: 'button' },
      el('span', { className: 'word', dir: 'auto' }),
      el('span', { className: 'visually-hidden' }),
      el('span', { className: 'links', 'aria-hidden': 'true' }),
      el('span', { className: 'marks', 'aria-hidden': 'true' }))
    tile.addEventListener('click', () => onClick(index))
    return tile
  })
  $('#board').append(...tiles)

  $('#board').addEventListener('keydown', e => {
    const index = tiles.indexOf(document.activeElement)
    const column = index % 5
    const target = {
      ArrowLeft: column > 0 && index - 1,
      ArrowRight: column < 4 && index + 1,
      ArrowUp: index - 5,
      ArrowDown: index + 5,
    }[e.key]
    if (index >= 0 && Number.isInteger(target) && tiles[target]) {
      e.preventDefault()
      tiles[target].focus()
    }
  })
}

// Every update
////////////////////////////////////////////////////////////////////////////

export function render(state, previous) {
  renderColors(state)
  renderPage(state)
  renderTurn(state)
  renderBoard(state, previous)
  renderActions(state, previous)
  renderTeams(state)
  renderLog(state)
  renderSettings(state)
}

function renderColors({ teams }) {
  TEAMS.forEach(team => {
    document.documentElement.style.setProperty(`--${team}-deep`, teams[team].deep)
    document.documentElement.style.setProperty(`--${team}-light`, teams[team].light)
  })
}

function renderPage(state) {
  const yourMove = isMyTurnToClue(state) || (isMyTurnToGuess(state) && !!state.game.clue)
  document.title = yourMove ? '(*) Your turn – Clues For Two' : 'Clues For Two'
  setData(document.body, 'team', TEAMS.includes(state.you.team) && state.you.team)
  document.body.classList.toggle('your-move', yourMove)
  $('#room-name').textContent = state.room.name
}

export function describeTurn(state) {
  const { game, you } = state
  const active = teamName(state, game.turn)
  if (game.over) {
    const loser = teamName(state, game.winner === 'red' ? 'blue' : 'red')
    return {
      status: 'Game over',
      headline: `${teamName(state, game.winner)} wins!`,
      detail: game.endReason === 'assassin' ? `${loser} found the assassin.` : 'They found all of their agents.',
    }
  }
  if (!game.clue) {
    if (isMyTurnToClue(state)) {
      return { status: `You're ${active}'s spymaster`, headline: 'Give your team a clue', detail: 'Tap the cards it is about first.' }
    }
    const spymaster = state.players.find(p => p.team === game.turn && p.role === 'spymaster')
    return {
      status: `${active}'s turn`,
      headline: spymaster ? 'Waiting for a clue' : 'Needs a spymaster',
      detail: spymaster ? `${spymaster.nickname} is thinking.`
        : you.team === game.turn ? 'Someone on your team has to see the key.' : `Someone on ${active} has to take the role.`,
    }
  }
  if (guessers(state).length === 0) {
    return {
      status: `${active} has nobody to guess`,
      headline: clueText(game.clue),
      detail: you.team === game.turn && you.role === 'spymaster'
        ? 'Ask someone to join your team, or end the turn.' : `Someone has to join ${active}.`,
    }
  }
  const guesses = game.guessesAllowed
    ? `Guess ${Math.min(game.guessesUsed + 1, game.guessesAllowed)} of ${game.guessesAllowed}`
    : `${plural(game.guessesUsed, 'guess', 'guesses')} so far`
  const together = state.room.consensus === 'consensus' && guessers(state).length > 1
  return {
    status: isMyTurnToGuess(state) ? 'Your team is guessing' : `${active} is guessing`,
    headline: clueText(game.clue),
    detail: describeVote(state) || (together ? `${guesses}. Everyone has to pick the same card` : guesses),
  }
}

// Where the team stands when everyone has to pick the same card.
function describeVote(state) {
  const { room, game } = state
  const voters = guessers(state)
  if (room.consensus === 'single') return null
  const votes = voters.filter(voter => voter.proposal !== null)
  if (votes.length === 0) return null

  const name = proposal => proposal === 'end' ? 'ending the turn' : game.board[proposal].word
  const picks = new Set(votes.map(voter => voter.proposal))
  if (picks.size > 1) return `${isMyTurnToGuess(state) ? 'Your' : 'Their'} picks differ`
  const [pick] = picks
  const undecided = voters.filter(voter => voter.proposal === null).map(voter => voter.nickname)
  if (undecided.length === 0) return `All agreed on ${name(pick)}. Tap it again to confirm`
  return `${votes.length} of ${voters.length} for ${name(pick)}, waiting for ${undecided.length > 1 ? `${undecided.length} others` : undecided[0]}`
}

function renderTurn(state) {
  const { game } = state
  const { status, headline, detail } = describeTurn(state)
  $('#turn').dataset.turn = game.over ? game.winner : game.turn
  $('#turn').classList.toggle('over', game.over)
  $('#turn-status').textContent = status
  $('#turn-headline').textContent = headline
  $('#turn-headline').classList.toggle('long', headline.length > 14)
  $('#turn-detail').textContent = detail
  TEAMS.forEach(team => {
    $(`#remaining-${team}`).replaceChildren(
      el('b', {}, game.remaining[team]), el('span', {}, 'left'),
      el('span', { className: 'visually-hidden' }, ` for ${teamName(state, team)}`))
  })
}

function renderBoard(state, previous) {
  const { game } = state
  const isNewGame = previous?.game.id !== game.id
  const board = $('#board')
  if (isNewGame) {
    // Restart the dealing animation.
    board.classList.remove('dealing')
    void board.offsetWidth
    board.classList.add('dealing')
  }
  board.classList.toggle('key', state.you.role === 'spymaster' || game.over)
  board.classList.toggle('over', game.over)

  const choosing = isMyTurnToClue(state)
  game.board.forEach((tile, index) => {
    const button = board.children[index]
    const [word, description, links, marks] = button.children
    const suggesting = state.players.filter(player => player.proposal === index)
    const linked = game.clueWords.includes(index)
    const justFlipped = !isNewGame && tile.flipped && !previous.game.board[index].flipped

    setData(button, 'type', tile.type)
    button.classList.toggle('flipped', tile.flipped)
    button.classList.toggle('linked', linked)
    if (justFlipped) button.classList.add('turned')
    if (!tile.flipped) button.classList.remove('turned')
    button.setAttribute('aria-disabled', tile.flipped || game.over)
    if (choosing) button.setAttribute('aria-pressed', linked)
    else button.removeAttribute('aria-pressed')

    if (word.textContent !== tile.word) word.textContent = tile.word
    word.style.setProperty('--width', textWidth(tile.word))
    links.textContent = tile.clues.map(clue => clue.word).join(', ')
    marks.replaceChildren(...suggestionMarks(state, suggesting))
    button.title = tile.clues.map(clueText).join('\n')
    description.textContent = [
      tile.type && (TYPE_NAMES[tile.type] || `${state.teams[tile.type].name} agent`),
      tile.flipped && 'revealed',
      tile.clues.length > 0 && `clues: ${tile.clues.map(clueText).join(', ')}`,
      suggesting.length > 0 && `suggested by ${suggesting.map(player => player.nickname).join(', ')}`,
    ].filter(Boolean).map(part => `, ${part}`).join('')
  })
}

// Teammates show up by initial. Everyone else is just being unhelpful.
function suggestionMarks({ game }, players) {
  const teammates = players.filter(player => player.team === game.turn)
  const others = players.filter(player => player.team !== game.turn)
  const marks = [
    ...teammates.map(({ nickname, team }) =>
      el('span', { className: 'mark', data: { team }, title: nickname }, [...nickname][0].toUpperCase())),
    ...others.map(({ nickname }) => el('span', { className: 'mark other', title: nickname }, '😈')),
  ]
  if (marks.length <= MAX_MARKS) return marks
  const hidden = marks.splice(MAX_MARKS - 1)
  return [...marks, el('span', { className: 'mark more' }, `+${hidden.length}`)]
}

// The width of the longest unbreakable part of a word, relative to its font
// size. The stylesheet uses it to fit every word on its card.
// Measured at a typical size, because system fonts are spaced differently when large.
const MEASURING_SIZE = 20
const canvas = document.createElement('canvas').getContext('2d')
let widths = new Map()
function textWidth(text) {
  if (!widths.has(text)) {
    canvas.font = `600 ${MEASURING_SIZE}px ${getComputedStyle(document.body).fontFamily}`
    widths.set(text, Math.max(...text.split(/\s+/).map(part => canvas.measureText(part).width)) / MEASURING_SIZE)
  }
  return widths.get(text)
}
export function forgetTextWidths() {
  widths = new Map()
}

function renderActions(state, previous) {
  const { game, you } = state
  const choosing = isMyTurnToClue(state)
  $('#clue-form').hidden = !choosing
  if (choosing) {
    const mine = game.clueWords.filter(i => game.board[i].type === you.team)
    const risky = game.clueWords.filter(i => game.board[i].type !== you.team)
    const words = indexes => indexes.map(i => game.board[i].word).join(', ')
    $('#clue-links').textContent = [
      mine.length > 0 && `For ${words(mine)}.`,
      risky.length > 0 && `Careful, it might also suggest ${words(risky)}.`,
    ].filter(Boolean).join(' ') || 'Tap the cards your clue is about. Only you can see your selection.'

    if (String(previous?.game.clueWords) !== String(game.clueWords)) {
      $('#clue-count').value = mine.length === 0 ? '' : String(mine.length)
    }
  }

  const stuck = you.role === 'spymaster' && you.team === game.turn && game.canGuess && guessers(state).length === 0
  $('#end-turn').disabled = !isMyTurnToGuess(state) && !stuck
  $('#end-turn').hidden = (you.role === 'spymaster' && !stuck) || game.over || you.team === 'observers'
  $('#end-turn .marks').replaceChildren(
    ...suggestionMarks(state, state.players.filter(player => player.proposal === 'end')))
  $('#new-game').disabled = you.team === 'observers'
  $('#new-game').classList.toggle('primary', game.over)
}

function renderTeams(state) {
  const { you, players, room, game } = state
  const focused = document.activeElement

  TEAMS.forEach(team => {
    const container = $(`#teams .team[data-team="${team}"]`)
    const members = players.filter(player => player.team === team)
    const spymaster = members.find(player => player.role === 'spymaster')
    container.querySelector('.team-name').textContent = teamName(state, team)
    container.querySelector('.wins').textContent = plural(room.score[team], 'win', 'wins')
    container.querySelector('ul').replaceChildren(
      ...[spymaster, ...members.filter(player => player !== spymaster)].filter(Boolean)
        .map(player => describePlayer(state, player)))

    // The buttons stay in the page, so that updates don't interrupt a click.
    const join = container.querySelector('.join')
    join.textContent = `Join ${state.teams[team].name}`
    join.hidden = you.team === team
    const becomeSpymaster = container.querySelector('.become-spymaster')
    becomeSpymaster.textContent = spymaster ? 'Take over as spymaster' : 'Become spymaster'
    becomeSpymaster.hidden = you.team !== team || you.role === 'spymaster' || game.over || !!spymaster?.connected
  })
  // Don't leave keyboard users stranded when their button goes away.
  if (focused?.hidden && $('#teams').contains(focused)) $('#turn-headline').focus({ preventScroll: true })

  const observers = players.filter(player => player.team === 'observers')
  $('#observers').textContent = observers.length > 0
    ? `Watching: ${observers.map(player => player.nickname + (player === findYou(state) ? ' (you)' : '')).join(', ')}` : ''
  $('#observe').disabled = you.team === 'observers'
  $('#randomize').disabled = you.team === 'observers'
}

const findYou = ({ players, you }) => players.find(player => player.id === you.id)

function describePlayer(state, player) {
  const { game } = state
  let note = null
  if (!player.connected) note = 'reconnecting…'
  else if (player.role === 'spymaster') note = 'spymaster'
  else if (player.proposal === 'end') note = 'end turn?'
  else if (player.proposal !== null) note = `${game.board[player.proposal].word}?`
  return el('li', { className: player.connected ? '' : 'offline' },
    el('span', { className: 'name' }, player.nickname, player === findYou(state) && ' (you)'),
    note && el('span', { className: 'player-note' }, note))
}

// Groups the log into turns, newest first.
function renderLog(state) {
  const { game, room } = state
  const turns = []
  game.log.forEach(entry => {
    if (turns.at(-1)?.team !== entry.team) turns.push({ team: entry.team, clue: null, flips: [], end: null })
    const turn = turns.at(-1)
    if (entry.event === 'clue') turn.clue = entry
    if (entry.event === 'flip') turn.flips.push(entry)
    if (entry.event === 'endTurn') turn.end = entry.reason
  })

  const chip = ({ word, type }) => el('span', { className: 'chip patterned', data: { type } }, word)
  const cards = (label, list) => list.length > 0 && el('p', { className: 'log-cards' }, `${label} `, ...list.map(chip))
  // When the whole team decides, it doesn't matter who tapped last.
  const guess = flip => room.consensus === 'single'
    ? el('span', { className: 'log-guess' }, `${flip.playerName} `, chip(flip)) : chip(flip)
  const endings = { player: 'Ended their turn.', limit: 'Out of guesses.', time: 'Ran out of time.' }

  $('#log-list').replaceChildren(...turns.reverse().map(({ team, clue, flips, end }) =>
    el('li', { data: { team } },
      el('p', { className: 'log-clue' },
        el('b', {}, clue ? clueText(clue.clue) : 'No clue'),
        ` ${teamName(state, team)}${clue ? `, ${clue.playerName}` : ''}`),
      cards('Meant', clue?.words?.filter(({ type }) => type === team) ?? []),
      cards('Risked', clue?.words?.filter(({ type }) => type !== team) ?? []),
      flips.length > 0 && el('p', { className: 'log-cards' }, clue?.words?.length > 0 && 'Guessed ', ...flips.map(guess)),
      end && el('p', { className: 'log-end' }, endings[end]))))
  $('#log').hidden = turns.length === 0
}

function renderSettings(state) {
  const { room, packs, you, teams } = state
  const observing = you.team === 'observers'
  $('#room-settings').disabled = observing
  $('#settings-observer').hidden = !observing

  $('#timer-length').value = room.mode === 'timed' ? String(room.timerSeconds) : 'off'
  $(`#consensus [value="${room.consensus}"]`).checked = true
  $(`#difficulty [value="${room.difficulty}"]`).checked = true
  $('#difficulty').disabled = room.difficultyLocked
  $('#difficulty-locked').hidden = !room.difficultyLocked

  if ($('#pack-list').children.length === 0) {
    $('#pack-list').append(...packs.available.map(name =>
      el('label', {}, el('input', { type: 'checkbox', value: name }), ` ${name}`)))
  }
  $('#pack-list').querySelectorAll('input').forEach(input => {
    input.checked = packs.enabled.includes(input.value)
  })
  $('#custom-words-field').hidden = !packs.enabled.includes('Custom')
  $('#word-pool').textContent = `${packs.total} words, ${packs.unused} not played yet.`

  TEAMS.forEach(team => {
    const swatches = $(`.swatches[data-team="${team}"]`)
    const { palette, color } = teams[team]
    if (swatches.children.length === 0) {
      swatches.append(...palette.map(({ name, deep, light }) => {
        const swatch = el('button', { type: 'button', className: 'swatch', value: name, title: capitalize(name) })
        swatch.setAttribute('aria-label', `${capitalize(name)} for team ${team === 'red' ? 1 : 2}`)
        swatch.style.setProperty('--deep', deep)
        swatch.style.setProperty('--light', light)
        return swatch
      }))
    }
    const taken = teams[team === 'red' ? 'blue' : 'red'].color
    swatches.querySelectorAll('button').forEach(swatch => {
      swatch.setAttribute('aria-pressed', swatch.value === color)
      swatch.disabled = swatch.value === taken
    })
  })
}

// The countdown runs in the browser. deadline is in performance.now() time.
export function renderTimer(deadline, totalSeconds) {
  $('#timer').hidden = deadline === null
  if (deadline === null) return
  const secondsLeft = Math.max(0, (deadline - performance.now()) / 1000)
  const rounded = Math.ceil(secondsLeft)
  $('#timer-text').textContent = `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')}`
  $('#timer-bar').style.setProperty('--left', Math.min(1, secondsLeft / totalSeconds))
  $('#timer').classList.toggle('urgent', secondsLeft <= 10)
}
