const crypto = require('crypto')
const path = require('path')
const express = require('express')

const ADMIN_DIR = path.join(__dirname, '..', 'admin')
const MIN_PASSWORD_LENGTH = 12
const MAX_FAILURES = 10             // wrong passwords, from anyone, per FAILURE_WINDOW
const FAILURE_WINDOW = 60_000

const hash = text => crypto.createHash('sha256').update(text).digest()

// The browser asks for the password by itself, and sends it with every request.
// Any user name will do.
function requirePassword(password) {
  const expected = hash(password)
  let failures = []

  return (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    const now = Date.now()
    failures = failures.filter(time => now - time < FAILURE_WINDOW)
    if (failures.length >= MAX_FAILURES) return res.status(429).send('Too many wrong passwords. Try again in a minute.')

    const [scheme, encoded = ''] = (req.header('authorization') || '').split(' ')
    if (scheme.toLowerCase() === 'basic') {
      const credentials = Buffer.from(encoded, 'base64').toString()
      if (crypto.timingSafeEqual(hash(credentials.slice(credentials.indexOf(':') + 1)), expected)) return next()
      failures.push(now)
    }
    res.set('WWW-Authenticate', 'Basic realm="Clues For Two admin", charset="UTF-8"')
    res.status(401).send('Wrong password.')
  }
}

// The admin page, or null if there is no usable password.
//   getStatus()       resolves to what the page shows, or null if another server hosts the games
//   closeRoom(name)   returns whether there was such a room
function createAdmin(password, { getStatus, closeRoom }) {
  if (!password) return null
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`The admin page is off: ADMIN_PASSWORD needs at least ${MIN_PASSWORD_LENGTH} characters`)
    return null
  }

  const admin = express.Router()
  admin.use(requirePassword(password))
  admin.get('/', (req, res, next) => {
    // The page's own links need the slash. Relative, for games in a subdirectory.
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect('admin/')
    next()
  })
  admin.use(express.static(ADMIN_DIR, { cacheControl: false }))

  admin.get('/rooms', async (req, res) => {
    const status = await getStatus()
    if (status) res.send(status)
    else res.status(503).send('Another server is running the games.')
  })
  // Other websites can't send JSON here, so they can't close rooms using the
  // password that the browser remembers.
  admin.post('/close', express.json(), (req, res) => {
    if (!req.is('json') || typeof req.body.room !== 'string') return res.status(400).send('Which room?')
    res.send({ ok: closeRoom(req.body.room) })
  })
  return admin
}

module.exports = { createAdmin }
