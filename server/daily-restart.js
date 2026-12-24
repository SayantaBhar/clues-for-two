// Restarts the Heroku dynos once a day, warning players beforehand.
// Enabled by the doDailyRestart setting. Needs the API_TOKEN environment
// variable to be set to a Heroku API token.
function scheduleDailyRestart(settings, announce) {
  const isTime = (now, hour, minute) => now.getHours() === hour && now.getMinutes() === minute

  // Starting now, so that restarting takes effect only once.
  let lastMinute = new Date().getMinutes()

  setInterval(() => {
    const now = new Date()
    if (now.getMinutes() === lastMinute) return
    lastMinute = now.getMinutes()
    if (isTime(now, settings.restartWarningHour, settings.restartWarningMinute)) {
      announce('The server will restart in 10 minutes.')
    }
    if (isTime(now, settings.restartHour, settings.restartMinute)) {
      announce('The server is restarting for maintenance.')
      restartDynos(settings.herokuApp)
    }
  }, 1000)
}

async function restartDynos(appName) {
  try {
    const response = await fetch(`https://api.heroku.com/apps/${appName}/dynos`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.heroku+json; version=3',
        Authorization: `Bearer ${process.env.API_TOKEN}`,
      },
    })
    if (!response.ok) console.error('Daily restart failed:', response.status, await response.text())
  } catch (e) {
    console.error('Daily restart failed:', e)
  }
}

module.exports = { scheduleDailyRestart }
