export const $ = selector => document.querySelector(selector)

// Builds an element. Strings become text, never HTML: words, clues and
// nicknames are typed in by other players.
export function el(tag, props = {}, ...children) {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === 'data') Object.assign(element.dataset, value)
    else if (key in element) element[key] = value
    else element.setAttribute(key, value)
  }
  element.append(...children.filter(child => child !== null && child !== undefined && child !== false))
  return element
}

export function setData(element, key, value) {
  if (value) element.dataset[key] = value
  else delete element.dataset[key]
}

// Notices
////////////////////////////////////////////////////////////////////////////

// As popovers, notices show up on top of any open dialog. Browsers without
// popovers show them below it.
function raise(notice) {
  if (!notice.showPopover) return
  if (notice.matches(':popover-open')) notice.hidePopover()
  notice.showPopover()
}

export function hideNotice(notice) {
  notice.hidden = true
  if (notice.hidePopover && notice.matches(':popover-open')) notice.hidePopover()
}

export function showNotice(notice) {
  notice.hidden = false
  raise(notice)
}

let toastTimeout = null
export function toast(text) {
  showNotice($('#toast'))
  $('#toast').textContent = text    // after showing it, so that screen readers notice
  clearTimeout(toastTimeout)
  toastTimeout = setTimeout(() => hideNotice($('#toast')), 5000)
}

export function showConnectionLost(lost) {
  if (lost === !$('#connection').hidden) return
  if (lost) showNotice($('#connection'))
  else hideNotice($('#connection'))
}

export function announce(text) {
  $('#announcer').textContent = text
}

// Dialogs
////////////////////////////////////////////////////////////////////////////

function openDialog(dialog) {
  dialog.showModal()
  if (!$('#connection').hidden) raise($('#connection'))
}

// Messages are shown one at a time. Resolves to true if the player pressed OK,
// false if they dismissed the message, or null if it was closed by the page.
const messages = []

export function showMessage(text, options = {}) {
  return new Promise(resolve => {
    messages.push({ text, options, resolve })
    if (messages.length === 1) showNextMessage()
  })
}

function showNextMessage() {
  const { text, options: { ok = 'OK', cancel = null, value = null } } = messages[0]
  $('#message-text').textContent = text
  $('#message-ok').textContent = ok
  $('#message-cancel').textContent = cancel || ''
  $('#message-cancel').hidden = !cancel
  $('#message-value').value = value || ''
  $('#message-value').hidden = !value
  if (!$('#message').open) openDialog($('#message'))
  if (value) $('#message-value').select()
}

function answerMessage(answer) {
  const message = messages.shift()
  if (messages.length > 0) showNextMessage()
  else $('#message').close()
  message?.resolve(answer)
}

export function closeDialogs() {
  const closed = messages.splice(0)
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close())
  closed.forEach(message => message.resolve(null))
}

// Any button with data-opens="id" opens that dialog. Clicking outside closes it.
export function setUpDialogs() {
  document.querySelectorAll('[data-opens]').forEach(button => {
    button.addEventListener('click', () => openDialog($('#' + button.dataset.opens)))
  })
  document.querySelectorAll('#settings, #help').forEach(dialog => {
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close() })
  })
  $('#message-ok').addEventListener('click', () => answerMessage(true))
  $('#message-cancel').addEventListener('click', () => answerMessage(false))
  $('#message').addEventListener('cancel', e => {
    e.preventDefault()
    answerMessage(false)
  })
  // Browsers let a second Escape through whatever the page says.
  $('#message').addEventListener('close', () => {
    if (messages.length > 0 && !$('#message').open) answerMessage(false)
  })
}
