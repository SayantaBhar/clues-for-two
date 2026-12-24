const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Game, otherTeam } = require('../server/game.js')
const { words } = require('./helpers.js')

const newGame = options => new Game(1, words.slice(0, 25), options)
const find = (game, type) => game.board.findIndex(tile => tile.type === type && !tile.flipped)
const count = (game, type) => game.board.filter(tile => tile.type === type).length

test('the starting team has 9 agents, the other 8, with 7 bystanders and 1 assassin', () => {
  for (let i = 0; i < 50; i++) {
    const game = newGame()
    assert.equal(count(game, game.turn), 9)
    assert.equal(count(game, otherTeam(game.turn)), 8)
    assert.equal(count(game, 'neutral'), 7)
    assert.equal(count(game, 'death'), 1)
  }
})

test('a correct guess keeps the turn', () => {
  const game = newGame()
  const team = game.turn
  game.flipTile(find(game, team), 'A')
  assert.equal(game.turn, team)
  assert.equal(game.remaining(team), 8)
})

test('a bystander or an opposing agent ends the turn', () => {
  for (const type of ['neutral', 'other']) {
    const game = newGame()
    const team = game.turn
    game.declareClue('HINT', '2')
    game.flipTile(find(game, type === 'other' ? otherTeam(team) : type), 'A')
    assert.equal(game.turn, otherTeam(team))
    assert.equal(game.clue, null)
    assert.equal(game.guessesUsed, 0)
  }
})

test('the assassin loses the game', () => {
  const game = newGame()
  const team = game.turn
  game.flipTile(find(game, 'death'), 'A')
  assert.equal(game.over, true)
  assert.equal(game.winner, otherTeam(team))
  assert.equal(game.endReason, 'assassin')
})

test('finding the last agent wins', () => {
  const game = newGame()
  const team = game.turn
  for (let i = 0; i < 9; i++) game.flipTile(find(game, team), 'A')
  assert.equal(game.winner, team)
  assert.equal(game.endReason, 'agents')
})

test("revealing the other team's last agent makes them win", () => {
  const game = newGame()
  const team = game.turn
  const other = otherTeam(team)
  game.board.filter(tile => tile.type === other).slice(1).forEach(tile => { tile.flipped = true })
  game.flipTile(find(game, other), 'A')
  assert.equal(game.winner, other)
})

test('nothing can happen after the game is over', () => {
  const game = newGame()
  game.flipTile(find(game, 'death'), 'A')
  const before = JSON.stringify(game)
  game.flipTile(find(game, 'neutral'), 'A')
  game.endTurn('player')
  assert.ok(game.declareClue('HINT', '1'))
  assert.equal(JSON.stringify(game), before)
})

test('a clue for n words allows n + 1 guesses', () => {
  const game = newGame()
  const team = game.turn
  game.declareClue('HINT', '2')
  game.flipTile(find(game, team), 'A')
  game.flipTile(find(game, team), 'A')
  assert.equal(game.turn, team)
  game.flipTile(find(game, team), 'A')
  assert.equal(game.turn, otherTeam(team))
  assert.deepEqual(game.log.at(-1), { event: 'endTurn', team, reason: 'limit' })
})

test('0 and unlimited clues, and no clue at all, have no guess limit', () => {
  for (const clueCount of ['0', 'unlimited', null]) {
    const game = newGame()
    const team = game.turn
    if (clueCount !== null) game.declareClue('HINT', clueCount)
    for (let i = 0; i < 8; i++) game.flipTile(find(game, team), 'A')
    assert.equal(game.turn, team, `count ${clueCount}`)
  }
})

test('the guess limit can be turned off', () => {
  const game = newGame({ enforceGuessLimit: false })
  const team = game.turn
  game.declareClue('HINT', '1')
  assert.equal(game.guessesAllowed, null)
  for (let i = 0; i < 5; i++) game.flipTile(find(game, team), 'A')
  assert.equal(game.turn, team)
})

test("guesses made before the clue don't count against it", () => {
  const game = newGame()
  const team = game.turn
  game.flipTile(find(game, team), 'A')
  game.flipTile(find(game, team), 'A')
  game.declareClue('HINT', '1')
  game.flipTile(find(game, team), 'A')
  assert.equal(game.turn, team)
})

test('clues are validated', () => {
  const game = newGame()
  assert.match(game.declareClue('  ', '1'), /Enter a clue/)
  assert.match(game.declareClue('HINT', '12'), /how many/)
  assert.match(game.declareClue('HINT', ''), /how many/)
  assert.match(game.declareClue('word3', '1'), /WORD3 is on the board/)
  assert.match(game.declareClue('my-word3', '1'), /WORD3 is on the board/)
  assert.equal(game.clue, null)
  game.board.find(tile => tile.word === 'WORD3').flipped = true
  assert.equal(game.declareClue('word3', '1'), undefined)
  assert.match(game.declareClue('ANOTHER', '1'), /already/)
})
