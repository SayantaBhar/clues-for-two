const crypto = require('crypto')
const { Game, BOARD_SIZE, shuffle, otherTeam } = require('./game.js')
const { parseCustomWords, CUSTOM_PACK } = require('./words.js')

const TEAMS = ['red', 'blue']
const END_TURN = 'end'    // a guess proposal is a tile index or END_TURN
const MIN_TIMER = 30
const MAX_TIMER = 300
const MAX_SEATS = 100
const SAVE_FORMAT = 1      // increase it when older saved rooms can no longer be restored

const ROOM_OPTIONS = {
  difficulty: ['normal', 'hard'],
  mode: ['casual', 'timed'],
  consensus: ['single', 'consensus'],
}

// A room, its players and its current game.
//
// Every action takes the player making it and returns
//   true      something changed, so everyone needs an update
//   false     the action was ignored
//   a string  the action was refused, with a message for the player
class Room {
  constructor(name, password, settings, cardPacks, { now = Date.now, random = Math.random } = {}) {
    this.name = name
    this.password = password
    this.settings = settings
    this.cardPacks = cardPacks
    this.now = now
    this.random = random

    this.players = []         // everyone with a seat, see leave()
    this.nextPlayerId = 1
    this.difficulty = settings.difficulty
    this.mode = settings.mode
    this.consensus = settings.consensus
    this.timerSeconds = 60
    this.turnEndsAt = null
    this.score = { red: 0, blue: 0 }
    this.palette = { red: settings.redPalette[0], blue: settings.bluePalette[0] }

    this.enabledPacks = settings.defaultCardPacks.filter(pack => cardPacks.has(pack))
    this.customWords = []
    this.usedWords = new Set()
    this.nextGameId = 1
    this.startGame()
  }

  // Players
  ////////////////////////////////////////////////////////////////////////////

  // browserId is a secret that the browser remembers. Check seatOf() first: a
  // browser has one seat, so people can't get a second vote by opening the
  // invite link again, or guess after they have seen the key. It only stops
  // casual cheating: another browser has another id.
  // Returns null if the room is full.
  addPlayer(nickname, browserId = null) {
    if (this.players.length >= MAX_SEATS) {
      const expendable = this.players.find(player => player.away && !player.seenKey)
      if (!expendable) return null
      this.players = this.players.filter(player => player !== expendable)
    }
    const player = {
      id: this.nextPlayerId++,
      token: crypto.randomBytes(16).toString('hex'),  // secret, lets a player resume after a disconnect
      browserId,
      nickname: this.uniqueNickname(nickname),
      team: this.teamSize('red') > this.teamSize('blue') ? 'blue' : 'red',
      role: 'guesser',
      seenKey: false,
      retiredFrom: null,
      proposal: null,
      lastGuessAt: 0,
      lastActiveAt: this.now(),
      afkWarned: false,
      connected: true,
      disconnectedAt: null,
      away: false,
      quit: false,
    }
    this.players.push(player)
    return player
  }

  uniqueNickname(nickname, owner = null) {
    const taken = name => this.present.some(player => player !== owner && player.nickname === name)
    let name = nickname
    for (let i = 1; taken(name); i++) name = `${nickname}(${i})`
    return name
  }

  // Players who are in the room, or were a moment ago.
  get present() {
    return this.players.filter(player => !player.away)
  }

  disconnect(player) {
    player.connected = false
    player.disconnectedAt ??= this.now()
    player.proposal = null
  }

  // The player is no longer shown, but keeps their seat in case they return.
  // quit is for those who left on purpose, rather than losing their connection.
  leave(player, { quit = false } = {}) {
    this.disconnect(player)
    player.away = true
    player.quit = quit
    this.updateTimer()
  }

  seatOf(browserId) {
    return this.players.find(player => browserId && player.browserId === browserId)
  }

  comeBack(player, nickname = player.nickname) {
    const spymaster = this.spymaster(player.team)
    if (player.role === 'spymaster' && spymaster && spymaster !== player) this.retire(player)
    player.nickname = this.uniqueNickname(nickname, player)
    player.connected = true
    player.disconnectedAt = null
    player.away = false
    player.quit = false
    player.lastActiveAt = this.now()
    player.afkWarned = false
    this.updateTimer()
  }

  // For a spymaster who was replaced. They've seen the key, so they can only
  // watch until the next game.
  retire(player) {
    player.retiredFrom = player.team
    player.team = 'observers'
    player.role = 'guesser'
  }

  teamSize(team) {
    return this.present.filter(player => player.team === team).length
  }

  spymaster(team) {
    return this.present.find(player => player.team === team && player.role === 'spymaster')
  }

  // The players whose votes count. Those who lost their connection don't hold
  // up the rest of the team.
  guessers(team) {
    return this.players.filter(player => player.team === team && player.role === 'guesser' && player.connected)
  }

  isPlaying(player) {
    return TEAMS.includes(player.team)
  }

  joinTeam(player, team) {
    if (![...TEAMS, 'observers'].includes(team) || team === player.team) return false
    if (team === 'observers' || this.game.over) {
      player.role = 'guesser'
    } else if (player.seenKey) {
      // Anyone who has seen the key can't go back to guessing in this game.
      if (this.spymaster(team)) return "You've seen the key, so you can't guess until the next game."
      player.role = 'spymaster'
    }
    player.team = team
    player.retiredFrom = null
    player.proposal = null
    this.updateTimer()
    return true
  }

  becomeSpymaster(player) {
    if (this.game.over) return 'Start a new game first.'
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (player.role === 'spymaster') return false
    const current = this.spymaster(player.team)
    if (current?.connected) return 'Your team already has a spymaster.'
    if (current) this.retire(current)
    player.role = 'spymaster'
    player.seenKey = true
    player.proposal = null
    this.updateTimer()
    return true
  }

  // Spymasters stay where they are, since they've seen the key.
  randomizeTeams(player) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    const sizes = { red: 0, blue: 0 }
    TEAMS.forEach(team => { if (this.spymaster(team)) sizes[team]++ })
    const guessers = this.present.filter(p => this.isPlaying(p) && p.role === 'guesser')
    shuffle(guessers, this.random).forEach(guesser => {
      const team = sizes.red === sizes.blue
        ? (this.random() < 0.5 ? 'red' : 'blue')
        : (sizes.red < sizes.blue ? 'red' : 'blue')
      guesser.team = team
      guesser.proposal = null
      sizes[team]++
    })
    return true
  }

  // Room settings
  ////////////////////////////////////////////////////////////////////////////

  // In hard mode the assassin is hidden from spymasters, so the difficulty
  // can't change once one of them has seen the key.
  get difficultyLocked() {
    return !this.game.over && this.players.some(player => player.seenKey)
  }

  setDifficulty(player, difficulty) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (!ROOM_OPTIONS.difficulty.includes(difficulty)) return false
    if (this.difficultyLocked) return 'The difficulty is fixed once a spymaster has seen the key.'
    this.difficulty = difficulty
    return true
  }

  setMode(player, mode) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (!ROOM_OPTIONS.mode.includes(mode) || mode === this.mode) return false
    this.mode = mode
    this.resetTimer()
    return true
  }

  setTimer(player, seconds) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (!Number.isInteger(seconds) || seconds < MIN_TIMER || seconds > MAX_TIMER) return false
    if (seconds === this.timerSeconds) return false
    this.timerSeconds = seconds
    this.resetTimer()
    return true
  }

  setConsensus(player, consensus) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (!ROOM_OPTIONS.consensus.includes(consensus) || consensus === this.consensus) return false
    this.consensus = consensus
    this.clearProposals()
    return true
  }

  setColor(player, team, name) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (!TEAMS.includes(team)) return false
    const palette = this.settings[team + 'Palette'].find(p => p.name === name)
    if (!palette) return false
    if (this.palette[otherTeam(team)].name === name) return 'The other team is already using that color.'
    this.palette[team] = palette
    return true
  }

  resetScore(player) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    this.score = { red: 0, blue: 0 }
    return true
  }

  // Words
  ////////////////////////////////////////////////////////////////////////////

  get availablePacks() {
    return [...this.cardPacks.keys(), ...(this.settings.allowCustomCardPack ? [CUSTOM_PACK] : [])]
  }

  togglePack(player, pack) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (!this.availablePacks.includes(pack)) return false
    this.enabledPacks = this.enabledPacks.includes(pack)
      ? this.enabledPacks.filter(name => name !== pack)
      : [...this.enabledPacks, pack]
    this.packsChanged()
    return true
  }

  setCustomWords(player, text) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (!this.settings.allowCustomCardPack || typeof text !== 'string') return false
    this.customWords = parseCustomWords(text)
    this.packsChanged()
    return true
  }

  // Building the pool is slow with many packs, and every update needs its size.
  get wordPool() {
    this.cachedPool ??= [...new Set(this.enabledPacks.flatMap(
      pack => pack === CUSTOM_PACK ? this.customWords : this.cardPacks.get(pack)))]
    return this.cachedPool
  }

  get unusedWords() {
    this.cachedUnused ??= this.wordPool.filter(word => !this.usedWords.has(word))
    return this.cachedUnused
  }

  packsChanged() {
    this.cachedPool = null
    this.cachedUnused = null
  }

  // Playing
  ////////////////////////////////////////////////////////////////////////////

  // gameId is the game the player is looking at, so that two people starting
  // a new game at the same time don't start two.
  newGame(player, gameId) {
    if (!this.isPlaying(player)) return 'Join a team first.'
    if (gameId !== this.game.id) return false
    return this.startGame()
  }

  startGame() {
    const pool = this.wordPool
    if (pool.length < BOARD_SIZE) {
      return `A board needs ${BOARD_SIZE} different words, but the selected packs only have ${pool.length}.`
    }
    let unused = this.unusedWords
    if (unused.length < BOARD_SIZE) {
      this.usedWords.clear()
      unused = pool
    }
    const words = shuffle(unused, this.random).slice(0, BOARD_SIZE)
    words.forEach(word => this.usedWords.add(word))
    this.cachedUnused = null

    this.game = new Game(this.nextGameId++, words, {
      enforceGuessLimit: this.settings.enforceGuessLimit,
      random: this.random,
    })
    this.players.forEach(player => {
      player.role = 'guesser'
      player.team = player.retiredFrom || player.team
      player.retiredFrom = null
      player.seenKey = false
      player.proposal = null
      player.lastGuessAt = 0
    })
    this.resetTimer()
    return true
  }

  // gameId and turnNumber are what the player was looking at. A click that was
  // on its way while the turn changed must not flip a card.
  clickTile(player, index, gameId, turnNumber) {
    const game = this.game
    if (gameId !== game.id || turnNumber !== game.turnNumber || game.over) return false
    if (!Number.isInteger(index) || !game.board[index] || game.board[index].flipped) return false

    if (player.role === 'spymaster') {
      if (player.team !== game.turn || game.clue) return false
      game.toggleClueWord(index)
      return true
    }
    if (player.seenKey) return false    // a former spymaster, now observing
    if (player.team !== game.turn) {
      return this.settings.enableTrolling && this.propose(player, index)
    }
    if (!this.canGuess) return 'Wait for the clue.'
    return this.decide(player, index, () => game.flipTile(index, player.nickname))
  }

  declareClue(player, word, count) {
    if (player.role !== 'spymaster' || player.team !== this.game.turn) return false
    if (typeof word !== 'string' || typeof count !== 'string') return false
    return this.game.declareClue(word, count, player.nickname) || true
  }

  endTurn(player, gameId, turnNumber) {
    const game = this.game
    if (gameId !== game.id || turnNumber !== game.turnNumber || game.over) return false
    if (player.team !== game.turn) return false
    if (player.role === 'spymaster') {
      if (this.guessers(game.turn).length > 0) return false
      game.endTurn('player')
      this.afterMove()
      return true
    }
    if (!this.canGuess) return 'Wait for the clue.'
    return this.decide(player, END_TURN, () => game.endTurn('player'))
  }

  get canGuess() {
    return !this.game.over && (!!this.game.clue || !this.settings.requireClue)
  }

  // Makes a move, once the whole team agrees if the room is set to that.
  //
  // The team can also come to agree because the last player to disagree left.
  // That doesn't make the move by itself, since moves can't be undone. Someone
  // has to confirm it by proposing it again.
  decide(player, proposal, move) {
    if (this.consensus === 'consensus' && !this.isUnanimous(proposal)) {
      const result = this.propose(player, proposal)
      if (result !== true || !this.isUnanimous(proposal)) return result
    }
    move()
    this.afterMove()
    return true
  }

  // Proposing the same thing again takes the proposal back.
  propose(player, proposal) {
    if (player.proposal === proposal) {
      player.proposal = null
      return true
    }
    const now = this.now()
    if (now - player.lastGuessAt < this.settings.minGuessDelay) return 'Wait a second before changing your pick.'
    player.proposal = proposal
    player.lastGuessAt = now
    return true
  }

  isUnanimous(proposal) {
    const voters = this.guessers(this.game.turn)
    return voters.length > 0 && voters.every(player => player.proposal === proposal)
  }

  clearProposals() {
    this.players.forEach(player => {
      player.proposal = null
      player.lastGuessAt = 0
    })
  }

  afterMove() {
    this.clearProposals()
    if (this.game.over) {
      this.score[this.game.winner]++
      this.turnEndsAt = null
    } else if (this.game.turnNumber !== this.timedTurn) {
      this.resetTimer()
    }
  }

  // Timer
  ////////////////////////////////////////////////////////////////////////////

  // The clock waits until the team whose turn it is has a spymaster or a clue.
  resetTimer() {
    this.timedTurn = this.game.turnNumber
    const running = this.mode === 'timed' && !this.game.over && (this.game.clue || this.spymaster(this.game.turn))
    this.turnEndsAt = running ? this.now() + this.timerSeconds * 1000 : null
  }

  // Call after anything that can change who is spymaster.
  updateTimer() {
    const waiting = !this.game.clue && !this.spymaster(this.game.turn)
    if (this.turnEndsAt === null || waiting) this.resetTimer()
  }

  // Returns true if time ran out.
  tick() {
    if (this.turnEndsAt === null || this.now() < this.turnEndsAt) return false
    this.game.endTurn('time')
    this.afterMove()
    return true
  }

  // What each player is allowed to know
  ////////////////////////////////////////////////////////////////////////////

  // Everything sent to a client goes through here. Never send the room or game
  // directly: that would give the key to anyone who opens their browser's
  // developer tools.
  viewFor(player) {
    const game = this.game
    const isSpymaster = player.role === 'spymaster'
    const seesKey = isSpymaster || game.over
    const seesLinks = team => game.over || (isSpymaster && player.team === team)
    const hideAssassin = this.difficulty === 'hard' && !game.over
    const typeOf = tile => {
      if (tile.flipped) return tile.type
      if (!seesKey) return null
      return tile.type === 'death' && hideAssassin ? 'neutral' : tile.type
    }

    return {
      you: { id: player.id, nickname: player.nickname, team: player.team, role: player.role },
      room: {
        name: this.name,
        difficulty: this.difficulty,
        difficultyLocked: this.difficultyLocked,
        mode: this.mode,
        consensus: this.consensus,
        timerSeconds: this.timerSeconds,
        score: this.score,
      },
      teams: {
        red: this.describeTeam('red'),
        blue: this.describeTeam('blue'),
      },
      players: this.present.map(({ id, nickname, team, role, proposal, connected }) =>
        ({ id, nickname, team, role, proposal, connected })),
      packs: this.describePacks(),
      timeLeft: this.turnEndsAt === null ? null : Math.max(0, this.turnEndsAt - this.now()),
      game: {
        id: game.id,
        turn: game.turn,
        turnNumber: game.turnNumber,
        over: game.over,
        canGuess: this.canGuess,
        winner: game.winner,
        endReason: game.endReason,
        remaining: { red: game.remaining('red'), blue: game.remaining('blue') },
        clue: game.clue,
        guessesUsed: game.guessesUsed,
        guessesAllowed: game.guessesAllowed,
        clueWords: isSpymaster && player.team === game.turn ? game.clueWords : [],
        board: game.board.map(tile => ({
          word: tile.word,
          flipped: tile.flipped,
          type: typeOf(tile),
          clues: tile.clues.filter(clue => seesLinks(clue.team)),
        })),
        log: game.log.map(({ tiles, ...entry }) => tiles && seesLinks(entry.team)
          ? { ...entry, words: tiles.map(i => ({ word: game.board[i].word, type: typeOf(game.board[i]) })) }
          : entry),
      },
    }
  }

  // For the admin page. Leaves out the password and everything about the cards,
  // because the admin may be playing too.
  describeForAdmin() {
    const secondsSince = time => Math.max(0, Math.round((this.now() - time) / 1000))
    const teamName = team => TEAMS.includes(team) ? this.describeTeam(team).name : 'watching'
    return {
      name: this.name,
      hasPassword: this.password !== '',
      turn: this.game.over ? null : teamName(this.game.turn),
      lastActive: secondsSince(Math.max(...this.players.map(player => player.lastActiveAt))),
      players: this.present.map(({ nickname, team, role, connected, lastActiveAt }) =>
        ({ nickname, team: teamName(team), role, connected, lastActive: secondsSince(lastActiveAt) })),
    }
  }

  // Saving
  ////////////////////////////////////////////////////////////////////////////

  // For JSON.stringify. Contains every secret, so it must never reach a client.
  toJSON() {
    const { name, password, players, nextPlayerId, difficulty, mode, consensus, timerSeconds, timedTurn, score,
      enabledPacks, customWords, usedWords, nextGameId, game, palette } = this
    return {
      format: SAVE_FORMAT,
      name, password, players, nextPlayerId, difficulty, mode, consensus, timerSeconds, timedTurn, score,
      enabledPacks, customWords, nextGameId, game,
      usedWords: [...usedWords],
      colors: { red: palette.red.name, blue: palette.blue.name },
      timeLeft: this.turnEndsAt === null ? null : this.turnEndsAt - this.now(),
    }
  }

  // Everyone starts out disconnected, and has the usual time to come back.
  // Returns null if the room was saved by a version that is too different.
  static restore({ format, usedWords, colors, timeLeft, game, ...saved }, settings, cardPacks, options) {
    if (format !== SAVE_FORMAT) return null
    const room = new Room(saved.name, saved.password, settings, cardPacks, options)
    Object.assign(room, saved)
    room.game = Game.restore(game)
    room.game.enforceGuessLimit = settings.enforceGuessLimit
    room.usedWords = new Set(usedWords)
    room.enabledPacks = saved.enabledPacks.filter(pack => room.availablePacks.includes(pack))
    TEAMS.forEach(team => {
      room.palette[team] = settings[team + 'Palette'].find(({ name }) => name === colors[team]) || room.palette[team]
    })
    room.packsChanged()
    room.turnEndsAt = timeLeft === null ? null : room.now() + timeLeft
    room.players.forEach(player => {
      player.disconnectedAt = null
      room.disconnect(player)
    })
    return room
  }

  describeTeam(team) {
    const { name, deep, light } = this.palette[team]
    return {
      name: this.settings[team + 'TeamName'] || name,
      color: name,
      deep,
      light,
      palette: this.settings[team + 'Palette'],
    }
  }

  describePacks() {
    return {
      available: this.availablePacks,
      enabled: this.enabledPacks,
      total: this.wordPool.length,
      unused: this.unusedWords.length,
    }
  }
}

module.exports = { Room, ROOM_OPTIONS }
