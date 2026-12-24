const defaults = require('../settings.js')
const { Room } = require('../server/room.js')

const words = Array.from({ length: 60 }, (_, i) => `WORD${i}`)
const cardPacks = new Map([['Test', words], ['Tiny', ['ONE', 'TWO']]])
const settings = { ...defaults, defaultCardPacks: ['Test'], minGuessDelay: 1000 }

// A room with a spymaster and two guessers on each team, and a clock the test
// controls. "Active" is the team whose turn it is.
function setUpRoom(overrides = {}) {
  const clock = { time: 1_000_000 }
  const room = new Room('Test', '', { ...settings, ...overrides }, cardPacks, { now: () => clock.time })
  const join = (name, team) => {
    const player = room.addPlayer(name)
    player.team = team
    return player
  }
  const active = room.game.turn
  const waiting = active === 'red' ? 'blue' : 'red'
  const players = {
    spymaster: join('Spy', active),
    guesser: join('Guess', active),
    guesser2: join('Guess2', active),
    otherSpymaster: join('OtherSpy', waiting),
    otherGuesser: join('OtherGuess', waiting),
    observer: join('Watch', 'observers'),
  }
  room.becomeSpymaster(players.spymaster)
  room.becomeSpymaster(players.otherSpymaster)

  // What a click or End turn sends along: what the player is looking at.
  const now = () => [room.game.id, room.game.turnNumber]
  const click = (player, index) => room.clickTile(player, index, ...now())
  const endTurn = player => room.endTurn(player, ...now())
  const giveClue = (count = '1') => room.declareClue(
    room.game.turn === active ? players.spymaster : players.otherSpymaster, 'HINT', count)
  const find = type => room.game.board.findIndex(tile => tile.type === type && !tile.flipped)
  return { room, clock, active, waiting, find, click, endTurn, giveClue, ...players }
}

module.exports = { setUpRoom, settings, cardPacks, words }
