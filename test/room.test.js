const { test } = require('node:test')
const assert = require('node:assert/strict')
const { cardPacks, setUpRoom, settings, words } = require('./helpers.js')
const { Room } = require('../server/room.js')

const hiddenTypes = view => view.game.board.filter(tile => !tile.flipped).map(tile => tile.type)
const nobodySeesTypes = new Set([null])

// Secrets
////////////////////////////////////////////////////////////////////////////

test('guessers and observers are never sent the key', () => {
  const { room, active, find, click, giveClue, spymaster, guesser, otherGuesser, observer } = setUpRoom()
  click(spymaster, find(active))
  click(spymaster, find('death'))
  for (const stage of ['choosing', 'clue given']) {
    if (stage === 'clue given') giveClue()
    for (const player of [guesser, otherGuesser, observer]) {
      const view = room.viewFor(player)
      assert.deepEqual(new Set(hiddenTypes(view)), nobodySeesTypes, stage)
      assert.ok(view.game.board.every(tile => tile.clues.length === 0), stage)
      assert.deepEqual(view.game.clueWords, [], stage)
      assert.ok(view.game.log.every(entry => !entry.words && !entry.tiles), stage)
    }
  }
})

test("no player is sent anyone's secrets", () => {
  const { room, guesser, spymaster } = setUpRoom()
  const guest = room.addPlayer('Guest', 'secret-browser-id')
  for (const player of [guesser, spymaster]) {
    const sent = JSON.stringify(room.viewFor(player))
    room.players.forEach(({ token }) => assert.ok(!sent.includes(token)))
    assert.ok(!sent.includes(guest.browserId))
  }
})

test('the cards a clue was linked to are shown only to the spymaster who gave it', () => {
  // Including risky cards that belong to the other team, or to nobody.
  for (const type of ['active', 'waiting', 'neutral', 'death']) {
    const { room, active, waiting, find, click, giveClue, spymaster, otherSpymaster, guesser } = setUpRoom()
    const tile = find({ active, waiting }[type] || type)
    click(spymaster, tile)
    assert.deepEqual(room.viewFor(spymaster).game.clueWords, [tile])
    assert.deepEqual(room.viewFor(otherSpymaster).game.clueWords, [])

    giveClue()
    assert.equal(room.viewFor(spymaster).game.board[tile].clues.length, 1, type)
    assert.equal(room.viewFor(otherSpymaster).game.board[tile].clues.length, 0, type)
    assert.equal(room.viewFor(spymaster).game.log[0].words.length, 1)
    assert.equal(room.viewFor(otherSpymaster).game.log[0].words, undefined)

    room.game.finish(active, 'agents')
    assert.equal(room.viewFor(guesser).game.board[tile].clues.length, 1, 'shown to all at the end')
  }
})

test('spymasters see the key, and everyone does once the game is over', () => {
  const { room, find, click, giveClue, spymaster, otherSpymaster, guesser } = setUpRoom()
  assert.ok(hiddenTypes(room.viewFor(spymaster)).every(Boolean))
  assert.ok(hiddenTypes(room.viewFor(otherSpymaster)).every(Boolean))
  giveClue()
  click(guesser, find('death'))
  assert.ok(hiddenTypes(room.viewFor(guesser)).every(Boolean))
})

test('hard mode hides the assassin from spymasters until the end', () => {
  const { room, find, click, giveClue, spymaster, otherSpymaster, guesser } = setUpRoom({ difficulty: 'hard' })
  click(spymaster, find('death'))
  giveClue()
  for (const player of [spymaster, otherSpymaster]) {
    assert.ok(!JSON.stringify(room.viewFor(player)).includes('"death"'))
  }
  click(guesser, find('death'))
  assert.equal(room.viewFor(spymaster).game.board.filter(tile => tile.type === 'death').length, 1)
})

// Roles
////////////////////////////////////////////////////////////////////////////

test('someone who has seen the key cannot go back to guessing', () => {
  const { room, active, waiting, find, click, giveClue, spymaster, observer } = setUpRoom()
  assert.match(room.joinTeam(spymaster, waiting), /seen the key/)
  assert.equal(room.joinTeam(spymaster, 'observers'), true)
  assert.deepEqual(new Set(hiddenTypes(room.viewFor(spymaster))), nobodySeesTypes)
  assert.equal(click(spymaster, find(active)), false, 'no hinting from the sidelines')

  assert.equal(room.joinTeam(spymaster, active), true)
  assert.equal(spymaster.role, 'spymaster')

  room.joinTeam(spymaster, 'observers')
  room.joinTeam(observer, active)
  room.becomeSpymaster(observer)
  assert.match(room.joinTeam(spymaster, active), /seen the key/)
  assert.equal(giveClue(), false, 'they can no longer give clues either')
})

test('leaving and coming back does not make someone forget the key', () => {
  const { room, spymaster, active } = setUpRoom()
  spymaster.browserId = 'browser'
  room.leave(spymaster)
  assert.ok(!room.present.includes(spymaster))
  assert.equal(room.difficultyLocked, true)

  assert.equal(room.seatOf('browser'), spymaster)
  assert.equal(room.seatOf('other'), undefined)
  assert.equal(room.seatOf(null), undefined, 'browsers without an id do not share a seat')
  room.comeBack(spymaster, 'New name')
  assert.equal(spymaster.role, 'spymaster')
  assert.equal(spymaster.team, active)
  assert.equal(spymaster.nickname, 'New name')
})

test('people who are away during a new game return to their team, as guessers', () => {
  const { room, guesser, spymaster, observer, active } = setUpRoom()
  room.leave(spymaster)
  room.leave(observer)
  room.newGame(guesser, room.game.id)
  assert.equal(room.difficultyLocked, false)
  room.comeBack(spymaster)
  room.comeBack(observer)
  assert.deepEqual([spymaster.team, spymaster.role, spymaster.seenKey], [active, 'guesser', false])
  assert.equal(observer.team, 'observers')
})

test('a spymaster who lost their connection can be replaced, and then only watches', () => {
  const { room, active, spymaster, guesser } = setUpRoom()
  assert.match(room.becomeSpymaster(guesser), /already has/)
  room.disconnect(spymaster)
  assert.equal(room.becomeSpymaster(guesser), true)
  room.comeBack(spymaster)
  assert.equal(room.spymaster(active), guesser)
  assert.equal(spymaster.team, 'observers')
  assert.deepEqual(new Set(hiddenTypes(room.viewFor(spymaster))), nobodySeesTypes)

  room.newGame(guesser, room.game.id)
  assert.equal(spymaster.team, active, 'they play again in the next game')
})

test('a spymaster who was away for long and replaced meanwhile only watches', () => {
  const { room, active, spymaster, guesser } = setUpRoom()
  room.disconnect(spymaster)
  room.leave(spymaster)
  room.becomeSpymaster(guesser)
  room.comeBack(spymaster)
  assert.equal(room.spymaster(active), guesser)
  assert.equal(spymaster.team, 'observers')
})

test('once the game is over, spymasters can change teams without there being two', () => {
  const { room, waiting, spymaster, otherSpymaster, active } = setUpRoom()
  room.game.finish(active, 'agents')
  assert.equal(room.joinTeam(spymaster, waiting), true)
  assert.equal(spymaster.role, 'guesser')
  assert.equal(room.spymaster(waiting), otherSpymaster)
})

test('only the spymaster whose turn it is can give a clue', () => {
  const { room, guesser, otherSpymaster, observer, spymaster } = setUpRoom()
  for (const player of [guesser, otherSpymaster, observer]) {
    assert.equal(room.declareClue(player, 'HINT', '1'), false)
  }
  assert.equal(room.game.clue, null)
  assert.equal(room.declareClue(spymaster, 'HINT', '1'), true)
})

// Moves
////////////////////////////////////////////////////////////////////////////

test('nobody can guess or end the turn before the clue', () => {
  for (const consensus of ['single', 'consensus']) {
    const { room, active, find, click, endTurn, guesser } = setUpRoom({ consensus })
    assert.match(click(guesser, find(active)), /Wait for the clue/)
    assert.match(endTurn(guesser), /Wait for the clue/)
    assert.equal(guesser.proposal, null)
    assert.equal(room.game.log.length, 0)
  }
})

test('groups who give clues out loud can turn that off', () => {
  const { room, active, waiting, find, click, endTurn, guesser } = setUpRoom({ requireClue: false, consensus: 'single' })
  assert.equal(click(guesser, find(active)), true)
  assert.equal(room.game.log.length, 1)
  assert.equal(endTurn(guesser), true)
  assert.equal(room.game.turn, waiting)
})

test('spymasters can neither guess nor end the turn', () => {
  const { active, find, click, endTurn, giveClue, spymaster } = setUpRoom()
  giveClue()
  assert.equal(click(spymaster, find(active)), false)
  assert.equal(endTurn(spymaster), false)
})

test('a spymaster without any guessers can end the turn, so that the game is not stuck', () => {
  const { room, waiting, endTurn, giveClue, spymaster, guesser, guesser2 } = setUpRoom()
  giveClue()
  room.joinTeam(guesser, 'observers')
  assert.equal(endTurn(spymaster), false)
  room.disconnect(guesser2)
  assert.equal(endTurn(spymaster), true)
  assert.equal(room.game.turn, waiting)
})

test('only the active team can end its turn', () => {
  const { room, waiting, endTurn, giveClue, guesser, otherGuesser, otherSpymaster, observer } = setUpRoom({ consensus: 'single' })
  giveClue()
  for (const player of [otherGuesser, otherSpymaster, observer]) assert.equal(endTurn(player), false)
  assert.equal(endTurn(guesser), true)
  assert.equal(room.game.turn, waiting)
})

test('only the active team can flip cards; others can only make suggestions', () => {
  const { room, active, find, click, giveClue, otherGuesser, observer, guesser } = setUpRoom({ consensus: 'single' })
  const tile = find(active)
  giveClue()
  for (const player of [otherGuesser, observer]) {
    assert.equal(click(player, tile), true)
    assert.equal(player.proposal, tile)
  }
  assert.equal(room.game.board[tile].flipped, false)
  click(guesser, tile)
  assert.equal(room.game.board[tile].flipped, true)
  assert.equal(otherGuesser.proposal, null)
})

test('suggestions from the other team can be turned off', () => {
  const { active, find, click, otherGuesser } = setUpRoom({ enableTrolling: false })
  assert.equal(click(otherGuesser, find(active)), false)
})

test('a suggestion sent just before the turn changes does not flip a card', () => {
  const { room, find, click, endTurn, giveClue, guesser, otherGuesser } = setUpRoom({ consensus: 'single' })
  giveClue()
  const seen = [room.game.id, room.game.turnNumber]
  endTurn(guesser)
  giveClue()
  const death = find('death')
  assert.equal(room.clickTile(otherGuesser, death, ...seen), false)
  assert.equal(room.endTurn(otherGuesser, ...seen), false)
  assert.equal(room.game.over, false)
  assert.equal(click(otherGuesser, death), true)
})

test('clicks with a bad card or meant for a previous game are ignored', () => {
  const { room, click, giveClue, guesser } = setUpRoom()
  giveClue()
  for (const index of [-1, 25, 1.5, '3', null, undefined, {}, '__proto__']) assert.equal(click(guesser, index), false)
  assert.equal(room.clickTile(guesser, 0, room.game.id - 1, room.game.turnNumber), false)
})

// Whole-team voting
////////////////////////////////////////////////////////////////////////////

test('a card flips once every guesser agrees', () => {
  const { room, active, find, click, giveClue, guesser, guesser2 } = setUpRoom({ consensus: 'consensus' })
  giveClue()
  const tile = find(active)
  click(guesser, tile)
  assert.equal(room.game.board[tile].flipped, false)
  click(guesser2, tile)
  assert.equal(room.game.board[tile].flipped, true)
  assert.equal(guesser.proposal, null)
  assert.equal(click(guesser, find(active)), true, 'the next pick can follow right away')
})

test('ending the turn is voted on too', () => {
  const { room, active, waiting, find, click, endTurn, giveClue, guesser, guesser2 } = setUpRoom({ consensus: 'consensus' })
  giveClue()
  endTurn(guesser)
  click(guesser2, find(active))
  assert.equal(room.game.turn, active)
  guesser2.lastGuessAt = 0
  endTurn(guesser2)
  assert.equal(room.game.turn, waiting)
})

test('when the last player to disagree goes, the others confirm by tapping again', () => {
  const goes = {
    disconnects: (room, player) => room.disconnect(player),
    leaves: (room, player) => room.leave(player),
    'starts watching': (room, player) => room.joinTeam(player, 'observers'),
    'changes team': (room, player) => room.joinTeam(player, room.game.turn === 'red' ? 'blue' : 'red'),
  }
  for (const [how, go] of Object.entries(goes)) {
    const { room, active, find, click, giveClue, guesser, guesser2 } = setUpRoom({ consensus: 'consensus' })
    giveClue()
    const tile = find(active)
    click(guesser, tile)
    go(room, guesser2)
    assert.equal(room.game.board[tile].flipped, false, `nothing flips by itself when a player ${how}`)
    assert.equal(click(guesser, tile), true)
    assert.equal(room.game.board[tile].flipped, true, how)
  }
})

test('proposals can be taken back, but not changed too quickly', () => {
  const { clock, active, find, click, giveClue, guesser } = setUpRoom({ consensus: 'consensus' })
  giveClue()
  const tile = find(active)
  click(guesser, tile)
  assert.match(click(guesser, find('neutral')), /Wait a second/)
  assert.equal(guesser.proposal, tile)
  assert.equal(click(guesser, tile), true)
  assert.equal(guesser.proposal, null)
  clock.time += 1000
  assert.equal(click(guesser, find('neutral')), true)
})

test('proposals are dropped when a player changes team or role, or voting is turned off', () => {
  for (const change of [
    (room, player, active) => room.joinTeam(player, active === 'red' ? 'blue' : 'red'),
    (room, player) => { room.joinTeam(room.players[0], 'observers'); room.becomeSpymaster(player) },
    (room, player) => room.setConsensus(player, 'single'),
    (room, player) => room.disconnect(player),
  ]) {
    const { room, active, find, click, giveClue, guesser } = setUpRoom({ consensus: 'consensus' })
    giveClue()
    click(guesser, find(active))
    assert.notEqual(guesser.proposal, null)
    change(room, guesser, active)
    assert.equal(guesser.proposal, null)
  }
})

// Games
////////////////////////////////////////////////////////////////////////////

test('starting a new game twice at once only starts one', () => {
  const { room, guesser, otherGuesser, spymaster } = setUpRoom()
  const { id } = room.game
  assert.equal(room.newGame(guesser, id), true)
  assert.equal(room.newGame(otherGuesser, id), false)
  assert.equal(room.game.id, id + 1)
  assert.equal(spymaster.role, 'guesser')
  assert.equal(room.joinTeam(spymaster, 'observers'), true)
  assert.equal(room.joinTeam(spymaster, 'red'), true)
  assert.equal(spymaster.role, 'guesser')
})

test('words are not repeated until the pool runs out', () => {
  const { room, guesser } = setUpRoom()
  const boardWords = () => room.game.board.map(tile => tile.word)
  const first = boardWords()
  assert.equal(room.viewFor(guesser).packs.unused, 35)
  room.newGame(guesser, room.game.id)
  assert.ok(boardWords().every(word => !first.includes(word)))
  assert.equal(room.viewFor(guesser).packs.unused, 10)
  assert.equal(room.newGame(guesser, room.game.id), true)
  assert.equal(new Set(boardWords()).size, 25)
  assert.equal(room.viewFor(guesser).packs.unused, 35)
})

test('a new game needs enough words, and keeps the current game otherwise', () => {
  const { room, guesser } = setUpRoom()
  const { id } = room.game
  assert.equal(room.viewFor(guesser).packs.unused, 35)
  room.togglePack(guesser, 'Test')
  room.togglePack(guesser, 'Tiny')
  assert.equal(room.viewFor(guesser).packs.total, 2)
  assert.equal(room.viewFor(guesser).packs.unused, 2)
  assert.match(room.newGame(guesser, id), /only have 2/)
  assert.equal(room.game.id, id)
  room.togglePack(guesser, 'Custom')
  room.setCustomWords(guesser, words.slice(0, 30).join('\n'))
  assert.equal(room.viewFor(guesser).packs.total, 32)
  assert.equal(room.newGame(guesser, id), true)
  assert.equal(room.customWords.length, 30, 'custom words carry over to the next game')
  assert.equal(room.newGame(guesser, room.game.id), true)
})

test('unknown card packs are ignored', () => {
  const { room, guesser } = setUpRoom()
  assert.equal(room.togglePack(guesser, 'constructor'), false)
  assert.equal(room.togglePack(guesser, undefined), false)
})

test('a win is added to the score once, however it came about', () => {
  for (const by of ['assassin', 'agents']) {
    const { room, find, click, giveClue, active, waiting, guesser } = setUpRoom({ consensus: 'single' })
    giveClue('unlimited')
    if (by === 'assassin') click(guesser, find('death'))
    else for (let i = 0; i < 9; i++) click(guesser, find(active))
    click(guesser, find('neutral'))
    const winner = by === 'assassin' ? waiting : active
    assert.deepEqual(room.score, { red: 0, blue: 0, [winner]: 1 }, by)
    assert.equal(room.resetScore(guesser), true)
    assert.deepEqual(room.score, { red: 0, blue: 0 })
  }
})

// Timer
////////////////////////////////////////////////////////////////////////////

test('the timer ends the turn, then waits for a team without a spymaster', () => {
  const { room, clock, active, waiting, spymaster, guesser } = setUpRoom()
  const timeLeft = () => room.viewFor(guesser).timeLeft
  room.setMode(guesser, 'timed')
  assert.equal(timeLeft(), 60_000)
  clock.time += 59_999
  assert.equal(room.tick(), false)
  clock.time += 1
  assert.equal(room.tick(), true)
  assert.equal(room.game.turn, waiting)
  assert.equal(room.game.log.at(-1).reason, 'time')

  room.leave(spymaster)
  clock.time += 60_000
  room.tick()
  assert.equal(room.game.turn, active)
  assert.equal(timeLeft(), null)
  room.becomeSpymaster(guesser)
  assert.equal(timeLeft(), 60_000)
  room.joinTeam(guesser, 'observers')
  assert.equal(timeLeft(), null, 'it stops when the spymaster goes before giving a clue')
})

test('the timer keeps running through correct guesses, and once a clue is given', () => {
  const { room, clock, active, find, click, giveClue, guesser, spymaster } = setUpRoom({ consensus: 'single' })
  room.setMode(guesser, 'timed')
  giveClue()
  clock.time += 20_000
  click(guesser, find(active))
  room.leave(spymaster)
  assert.equal(room.viewFor(guesser).timeLeft, 40_000)
})

test('the timer length is validated, and choosing the same one does not restart the turn', () => {
  const { room, clock, guesser } = setUpRoom()
  for (const seconds of [0, -5, NaN, Infinity, '90', 1e9]) assert.equal(room.setTimer(guesser, seconds), false)
  assert.equal(room.setTimer(guesser, 90), true)
  room.setMode(guesser, 'timed')
  clock.time += 30_000
  assert.equal(room.setTimer(guesser, 90), false)
  assert.equal(room.viewFor(guesser).timeLeft, 60_000)
})

// Room
////////////////////////////////////////////////////////////////////////////

test('difficulty is fixed once a spymaster has seen the key', () => {
  const { room, guesser, find, click, giveClue } = setUpRoom()
  assert.match(room.setDifficulty(guesser, 'hard'), /fixed/)
  giveClue()
  click(guesser, find('death'))
  assert.equal(room.setDifficulty(guesser, 'hard'), true)
})

test('observers cannot change the room', () => {
  const { room, observer } = setUpRoom()
  for (const result of [
    room.newGame(observer, room.game.id), room.setMode(observer, 'timed'), room.setTimer(observer, 90),
    room.setConsensus(observer, 'consensus'), room.setDifficulty(observer, 'hard'), room.resetScore(observer),
    room.randomizeTeams(observer), room.togglePack(observer, 'Tiny'), room.setCustomWords(observer, 'A'),
    room.setColor(observer, 'red', 'purple'), room.becomeSpymaster(observer),
  ]) assert.match(result, /Join a team/)
})

test('randomizing keeps spymasters in place and the teams even', () => {
  const { room, guesser, spymaster, otherSpymaster, observer, active, waiting } = setUpRoom()
  for (let i = 0; i < 20; i++) {
    room.randomizeTeams(guesser)
    assert.equal(spymaster.team, active)
    assert.equal(otherSpymaster.team, waiting)
    assert.equal(observer.team, 'observers')
    assert.ok(Math.abs(room.teamSize('red') - room.teamSize('blue')) <= 1)
  }
})

test('duplicate nicknames are numbered, and people who left free theirs up', () => {
  const { room, spymaster } = setUpRoom()
  assert.equal(room.addPlayer('Spy').nickname, 'Spy(1)')
  assert.equal(room.addPlayer('Spy').nickname, 'Spy(2)')
  room.leave(spymaster)
  assert.equal(room.addPlayer('Spy').nickname, 'Spy')
  room.comeBack(spymaster)
  assert.equal(spymaster.nickname, 'Spy(3)')
})

test('a full room gives up the seats of guessers who left, but not of anyone who has seen the key', () => {
  const { room, spymaster, guesser } = setUpRoom()
  while (room.players.length < 100) assert.ok(room.addPlayer('P'))
  assert.equal(room.addPlayer('Late'), null)
  room.leave(spymaster)
  assert.equal(room.addPlayer('Late'), null)
  room.leave(guesser)
  assert.ok(room.addPlayer('Late'))
  assert.ok(room.players.includes(spymaster))
})

test('teams cannot share a color', () => {
  const palette = [{ name: 'red' }, { name: 'green' }]
  const { room, guesser } = setUpRoom({ redPalette: palette, bluePalette: [{ name: 'blue' }, ...palette] })
  assert.match(room.setColor(guesser, 'blue', 'red'), /already using/)
  assert.equal(room.setColor(guesser, 'blue', 'green'), true)
  assert.equal(room.setColor(guesser, 'red', 'nope'), false)
})

// Saving
////////////////////////////////////////////////////////////////////////////

test('a saved room continues exactly where it was', () => {
  const { room, clock, active, find, click, giveClue, spymaster, guesser, guesser2, observer } = setUpRoom({ consensus: 'consensus' })
  room.setMode(guesser, 'timed')
  room.setColor(guesser, 'red', 'purple')
  room.setCustomWords(guesser, 'cat, dog')
  room.togglePack(guesser, 'Custom')
  click(spymaster, find(active))
  giveClue('2')
  click(guesser, find(active))
  click(guesser2, find(active))
  clock.time += 20_000

  const saved = JSON.stringify(room)
  const before = [spymaster, guesser, observer].map(player => room.viewFor(player))
  clock.time += 3_600_000
  const restored = Room.restore(JSON.parse(saved), room.settings, cardPacks, { now: () => clock.time })

  assert.ok(restored.players.every(player => !player.connected && !player.away))
  restored.players.forEach(player => restored.comeBack(player))
  const after = [spymaster, guesser, observer].map(({ token }) =>
    restored.viewFor(restored.players.find(player => player.token === token)))
  assert.deepEqual(after, before, 'including the time left')

  assert.equal(restored.newGame(restored.players[1], restored.game.id), true)
  assert.equal(restored.game.id, room.game.id + 1)
})

test('a saved room copes with changed settings, and a different format is refused', () => {
  const { room } = setUpRoom()
  const saved = { ...JSON.parse(JSON.stringify(room)), enabledPacks: ['Test', 'Gone'], colors: { red: 'gone', blue: 'green' } }
  const restored = Room.restore(saved, settings, cardPacks)
  assert.deepEqual(restored.enabledPacks, ['Test'])
  assert.deepEqual([restored.palette.red.name, restored.palette.blue.name], ['red', 'green'])
  assert.equal(Room.restore({ ...saved, format: 0 }, settings, cardPacks), null)
})
