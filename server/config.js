const fs = require('fs')
const path = require('path')
const defaults = require('../settings.js')

const LOCAL_SETTINGS = path.join(__dirname, '..', 'local_settings.js')

// Later sources win: settings.js, then local_settings.js, then the
// cluesfortwo_settings environment variable (a JSON object).
function loadSettings(env = process.env, localSettingsFile = LOCAL_SETTINGS) {
  const localSettings = fs.existsSync(localSettingsFile) ? require(localSettingsFile) : {}
  const settings = { ...defaults, ...localSettings, ...parseSettings(env.cluesfortwo_settings) }

  if (env.PORT) settings.port = env.PORT
  if (env.REQUIRE_HTTPS === 'true') settings.requireHttps = true
  if (env.REDIS_URL) settings.redisUrl = env.REDIS_URL
  if (env.ADMIN_PASSWORD) settings.adminPassword = env.ADMIN_PASSWORD

  return settings
}

function parseSettings(json) {
  if (!json) return {}
  try {
    const settings = JSON.parse(json)
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) return settings
    console.error('Ignoring cluesfortwo_settings, it is not a JSON object')
  } catch (e) {
    console.error('Ignoring cluesfortwo_settings, it is not valid JSON:', e.message)
  }
  return {}
}

module.exports = { loadSettings }
