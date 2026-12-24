const { test } = require('node:test')
const assert = require('node:assert/strict')
const settings = require('../settings.js')
const { loadCardPacks, parseCustomWords } = require('../server/words.js')

test('every configured card pack has enough clean words for a board', () => {
  const packs = loadCardPacks(settings.cardPacks)
  assert.equal(packs.size, settings.cardPacks.length)
  for (const [name, words] of packs) {
    assert.ok(words.length >= 25, name)
    assert.equal(new Set(words).size, words.length, name)
    assert.ok(words.every(word => word && word === word.trim()), name)
  }
})

test('a pack that does not exist is reported', () => {
  assert.throws(() => loadCardPacks([{ name: 'Klingon', jsonName: 'Klingon' }]), /Klingon/)
})

test('custom words are split, trimmed, upper-cased and deduplicated', () => {
  assert.deepEqual(parseCustomWords(' cat, dog;\r\nice cream\n\nCAT,,'), ['CAT', 'DOG', 'ICE CREAM'])
  assert.deepEqual(parseCustomWords('x'.repeat(41)), [])
})
