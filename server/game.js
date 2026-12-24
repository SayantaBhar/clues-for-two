const BOARD_SIZE = 25
const FIRST_TEAM_TILES = 9
const SECOND_TEAM_TILES = 8

const CLUE_COUNTS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'unlimited']
const MAX_CLUE_LENGTH = 40

const otherTeam = team => team === 'red' ? 'blue' : 'red'

// The rules of a single game. Knows nothing about players' permissions,
// rooms or the network; see room.js for those.
class Game {
  constructor(id, words, { enforceGuessLimit = true, random = Math.random } = {}) {
    if (words.length !== BOARD_SIZE) throw new Error(`A board needs ${BOARD_SIZE} words, got ${words.length}`)
    this.id = id
    this.enforceGuessLimit = enforceGuessLimit
    this.turn = random() < 0.5 ? 'red' : 'blue'
    this.turnNumber = 1
    this.over = false
    this.winner = null
    this.endReason = null   // 'agents' or 'assassin'
    this.guessesUsed = 0
    this.clue = null
    this.clueWords = []     // indexes of the tiles the spymaster is linking to the next clue
    this.log = []

    const types = shuffle([
      'death',
      ...Array(FIRST_TEAM_TILES).fill(this.turn),
      ...Array(SECOND_TEAM_TILES).fill(otherTeam(this.turn)),
      ...Array(BOARD_SIZE - 1 - FIRST_TEAM_TILES - SECOND_TEAM_TILES).fill('neutral'),
    ], random)
    this.board = words.map((word, i) => ({ word, type: types[i], flipped: false, clues: [] }))
  }

  // Picks up a game that was saved as JSON.
  static restore(saved) {
    return Object.assign(Object.create(Game.prototype), saved)
  }

  remaining(team) {
    return this.board.filter(tile => tile.type === team && !tile.flipped).length
  }

  // How many guesses the current clue allows, or null if there is no limit.
  // A clue of 0 is unlimited under the official rules.
  get guessesAllowed() {
    if (!this.enforceGuessLimit) return null
    const count = this.clue ? Number(this.clue.count) : 0
    return count > 0 ? count + 1 : null
  }

  toggleClueWord(index) {
    this.clueWords = this.clueWords.includes(index)
      ? this.clueWords.filter(i => i !== index)
      : [...this.clueWords, index]
  }

  // Returns an error message if the clue isn't allowed.
  declareClue(word, count, playerName) {
    if (this.over || this.clue) return 'There is already a clue for this turn.'
    word = word.trim().slice(0, MAX_CLUE_LENGTH)
    if (!word) return 'Enter a clue word.'
    if (!CLUE_COUNTS.includes(count)) return 'Choose how many words the clue is for.'

    const parts = [word, ...word.split(/[\s-]+/)].map(part => part.toUpperCase())
    const onBoard = this.board.find(tile => !tile.flipped && parts.includes(tile.word))
    if (onBoard) return `${onBoard.word} is on the board, so it can't be part of the clue.`

    this.clue = { word, count, team: this.turn }
    this.guessesUsed = 0
    this.clueWords.forEach(i => this.board[i].clues.push(this.clue))
    this.log.push({ event: 'clue', team: this.turn, clue: this.clue, playerName, tiles: this.clueWords })
    this.clueWords = []
  }

  flipTile(index, playerName) {
    const tile = this.board[index]
    if (this.over || tile.flipped) return
    const team = this.turn
    tile.flipped = true
    this.guessesUsed++
    this.log.push({ event: 'flip', team, word: tile.word, type: tile.type, playerName })

    if (tile.type === 'death') {
      this.finish(otherTeam(team), 'assassin')
    } else if (tile.type !== 'neutral' && this.remaining(tile.type) === 0) {
      this.finish(tile.type, 'agents')
    } else if (tile.type !== team) {
      this.switchTurn()
    } else if (this.guessesAllowed && this.guessesUsed >= this.guessesAllowed) {
      this.endTurn('limit')
    }
  }

  // reason: 'player', 'limit' or 'time'
  endTurn(reason) {
    if (this.over) return
    this.log.push({ event: 'endTurn', team: this.turn, reason })
    this.switchTurn()
  }

  switchTurn() {
    this.turn = otherTeam(this.turn)
    this.turnNumber++
    this.clue = null
    this.clueWords = []
    this.guessesUsed = 0
  }

  finish(winner, reason) {
    this.over = true
    this.winner = winner
    this.endReason = reason
    this.clueWords = []
  }
}

function shuffle(list, random = Math.random) {
  const result = [...list]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

module.exports = { Game, BOARD_SIZE, shuffle, otherTeam }
