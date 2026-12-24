const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRedisStore } = require('../server/store.js')
const { createKeeper } = require('../server/keeper.js')

// Needs a Redis or Valkey server that may be written to. Set TEST_REDIS_URL.
const url = process.env.TEST_REDIS_URL

test('the store works with a real server', { skip: !url }, async t => {
  t.mock.method(console, 'log', () => {})
  const store = createRedisStore(url)
  await store.connect()
  t.after(async () => {
    for (const key of await store.keys('test:')) await store.delete(key)
    store.close()
  })
  assert.equal(await store.get('test:a'), null)
  await store.set('test:a', 'één', 10)
  await store.setIfMissing('test:a', 'two', 10)
  await store.setIfMissing('test:b', 'three', 1)
  assert.equal(await store.get('test:a'), 'één')
  assert.deepEqual((await store.keys('test:')).sort(), ['test:a', 'test:b'])
  await store.extend('test:a', 1)
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.deepEqual(await store.keys('test:'), [])
})

test('hosting is handed over through a real server', { skip: !url }, async t => {
  t.mock.method(console, 'log', () => {})
  const [old, next] = [createRedisStore(url), createRedisStore(url)].map(createKeeper)
  t.after(async () => { await next.deleteRoom('den'); await next.release(); old.close(); next.close() })
  await old.takeOver()
  assert.equal(await old.check(), 'host')
  const taking = next.takeOver()
  while (await old.check() !== 'replaced') await new Promise(resolve => setTimeout(resolve, 20))
  await old.saveRoom('den', { name: 'Den' })
  await old.release()
  assert.deepEqual((await taking).find(({ name }) => name === 'Den'), { name: 'Den' })
  assert.equal(await next.check(), 'host')
})
