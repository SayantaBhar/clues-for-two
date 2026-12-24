import { $, hideNotice, showNotice } from './ui.js'

const DURATION = 2200

let animation = null
let missed = null    // a clue that arrived while the page was hidden

// Shows a clue in the middle of the screen, and then moves it to its place above
// the board. It covers the page, so that the tap that skips it can't flip a card.
export function showNewClue(clue) {
  hideNewClue()
  if (document.hidden) {
    missed = clue
    return
  }
  const { team, title, text } = clue
  const card = $('#new-clue-card')
  card.dataset.team = team
  $('#new-clue-title').textContent = title
  $('#new-clue-text').textContent = text
  $('#new-clue-text').classList.toggle('long', text.length > 14)
  showNotice($('#new-clue'))
  animation = card.animate(keyframes(card), { duration: DURATION })
  animation.onfinish = hideNewClue
}

export function hideNewClue() {
  missed = null
  animation?.cancel()
  animation = null
  hideNotice($('#new-clue'))
}

function keyframes(card) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return [{ opacity: 0 }, { opacity: 1, offset: .1 }, { opacity: 1, offset: .9 }, { opacity: 0 }]
  }
  const from = card.getBoundingClientRect()
  const to = $('#turn-headline').getBoundingClientRect()
  const x = to.left + to.width / 2 - from.left - from.width / 2
  const y = to.top + to.height / 2 - from.top - from.height / 2
  return [
    { transform: 'scale(.6)', opacity: 0, easing: 'cubic-bezier(.2, 1.4, .4, 1)' },
    { transform: 'none', opacity: 1, offset: .13 },
    { transform: 'none', opacity: 1, offset: .8, easing: 'ease-in' },
    { transform: `translate(${x}px, ${y}px) scale(${to.height / from.height})`, opacity: .3 },
  ]
}

$('#new-clue').addEventListener('click', hideNewClue)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && missed) showNewClue(missed)
})
