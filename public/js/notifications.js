import { $ } from './ui.js'
import { deviceStorage } from './storage.js'

const STORAGE_KEY = 'clues-for-two.notifications'

const wanted = () => deviceStorage.get(STORAGE_KEY) === true
const permitted = () => window.Notification?.permission === 'granted'

export function setUpNotifications() {
  const checkbox = $('#notifications')
  checkbox.checked = wanted() && permitted()
  if (!window.Notification) {
    checkbox.disabled = true
    showNote("This browser doesn't support notifications.")
  }

  checkbox.addEventListener('change', async () => {
    showNote('')
    if (checkbox.checked && await Notification.requestPermission() !== 'granted') {
      checkbox.checked = false
      showNote("Notifications are blocked. Allow them in your browser's settings for this site.")
    }
    if (checkbox.checked && !send("You'll be notified about new clues.")) {
      checkbox.checked = false
      checkbox.disabled = true
      showNote("This browser doesn't support notifications from web pages.")
    }
    deviceStorage.set(STORAGE_KEY, checkbox.checked)
  })
}

function showNote(text) {
  $('#notifications-note').textContent = text
  $('#notifications-note').hidden = !text
}

function send(body) {
  try {
    new Notification('Clues For Two', { body, vibrate: [100, 100], tag: 'turn', renotify: true })
    return true
  } catch (e) {
    // Android browsers only allow notifications from service workers.
    return false
  }
}

export function notify(body) {
  const looking = !document.hidden && document.hasFocus()
  if (!looking && wanted() && permitted()) send(body)
}
