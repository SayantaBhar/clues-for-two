const { test, expect } = require('@playwright/test')
const { default: AxeBuilder } = require('@axe-core/playwright')

const team = page => page.evaluate(() => document.body.dataset.team)
const join = async (page, nickname, button) => {
  await page.getByLabel('Nickname').fill(nickname)
  await page.getByRole('button', { name: button }).click()
  await expect(page.locator('#board')).toBeVisible()
}

// Starts a room with a spymaster on each team and a guesser on the team that
// goes first. Any page error fails the test.
async function setUpGame({ browser }, { nicknames = ['Ann', 'Bob', 'Cleo'], contextOptions = {} } = {}) {
  const errors = []
  const open = async url => {
    const page = await (await browser.newContext(contextOptions)).newPage()
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(() => {
      window.webSockets = []
      window.WebSocket = class extends WebSocket {
        constructor(...args) { super(...args); window.webSockets.push(this) }
      }
    })
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(url)
    return page
  }
  const first = await open('/')
  await first.getByLabel('Room name').fill(`Room ${Math.random().toString(36).slice(2, 10)}`)
  await first.getByLabel(/Password/).fill('a&b=c d')
  await join(first, nicknames[0], 'Create room')
  const second = await open(first.url())
  await join(second, nicknames[1], 'Join room')
  for (const page of [first, second]) {
    await page.getByRole('button', { name: 'Become spymaster' }).click()
    await page.getByRole('button', { name: 'Show me the key' }).click()
    await expect(page.locator('#board')).toHaveClass(/key/)
  }

  const active = await first.locator('#turn').getAttribute('data-turn')
  const addGuesser = async nickname => {
    const page = await open(first.url())
    await join(page, nickname, 'Join room')
    if (await team(page) !== active) await page.locator(`.team[data-team="${active}"] .join`).click()
    await expect(page.locator('body')).toHaveAttribute('data-team', active)
    return page
  }
  const guesser = await addGuesser(nicknames[2])

  const [spymaster, otherSpymaster] = await team(first) === active ? [first, second] : [second, first]
  const find = async type => (await spymaster.locator('.tile').evaluateAll(
    (tiles, wanted) => tiles.flatMap((tile, i) =>
      tile.dataset.type === wanted && !tile.classList.contains('flipped') ? [i] : []), type))
  return { spymaster, otherSpymaster, guesser, addGuesser, active, find, errors }
}

async function giveClue(page, word = 'zzyzx', count = '2') {
  await page.getByLabel('Clue', { exact: true }).fill(word)
  await page.getByLabel('Number').selectOption(count)
  await page.getByRole('button', { name: 'Give clue' }).click()
}

test('a game from the first clue to the assassin', async ({ browser }) => {
  const { spymaster, otherSpymaster, guesser, active, find, errors } = await setUpGame({ browser })
  const [one, two] = await find(active)
  const [death] = await find('death')

  await expect(guesser.locator('.tile[data-type]')).toHaveCount(0)
  await spymaster.locator('.tile').nth(one).click()
  await spymaster.locator('.tile').nth(two).click()
  await expect(spymaster.getByLabel('Number')).toHaveValue('2')

  await spymaster.getByLabel('Clue', { exact: true }).fill(await spymaster.locator('.word').nth(death).textContent())
  await spymaster.getByRole('button', { name: 'Give clue' }).click()
  await expect(spymaster.locator('#toast')).toContainText('is on the board')

  await spymaster.getByLabel('Clue', { exact: true }).fill('zzyzx')
  await spymaster.keyboard.press('Enter')
  await expect(guesser.locator('#turn-headline')).toHaveText('ZZYZX 2')
  await expect(guesser.locator('#turn-detail')).toHaveText('Guess 1 of 3')
  await expect(guesser).toHaveTitle(/Your turn/)
  await expect(spymaster.locator('.links').nth(one)).toHaveText('ZZYZX')
  await expect(otherSpymaster.locator('.links').nth(one)).toBeEmpty()

  await guesser.locator('.tile').nth(one).click()
  await expect(guesser.locator('.tile').nth(one)).toHaveAttribute('data-type', active)
  await expect(guesser.locator('#turn-detail')).toHaveText('Guess 2 of 3')

  await guesser.locator('.tile').nth(death).click()
  await expect(guesser.locator('#turn-headline')).toContainText('wins!')
  await expect(guesser.locator('.tile[data-type]')).toHaveCount(25)

  await guesser.getByRole('button', { name: 'New game' }).click()
  await expect(guesser.locator('.tile[data-type]')).toHaveCount(0)
  await expect(spymaster.locator('.tile[data-type]')).toHaveCount(0)
  await expect(spymaster.getByRole('button', { name: 'Become spymaster' })).toBeVisible()
  expect(errors).toEqual([])
})

test('nicknames, clues and custom words are never run as HTML', async ({ browser }) => {
  const nasty = '<img src=x>'
  const { spymaster, guesser, errors } = await setUpGame({ browser }, { nicknames: [nasty, nasty, nasty] })
  await giveClue(spymaster, nasty)
  await expect(guesser.locator('#turn-headline')).toHaveText(`${nasty.toUpperCase()} 2`)

  await guesser.getByRole('button', { name: 'Settings' }).click()
  await guesser.getByLabel('English (Original)').uncheck()
  await guesser.getByLabel('Custom').check()
  await guesser.getByLabel(/Your own words/).fill(Array.from({ length: 25 }, (_, i) => `<img src=${i}>`).join('\n'))
  await guesser.getByRole('button', { name: 'Done' }).click()
  await guesser.getByRole('button', { name: 'New game' }).click()
  await guesser.locator('#message-ok').click()
  await expect(guesser.locator('.word').first()).toHaveText(/^<IMG SRC=\d+>$/)
  await expect(guesser.locator('img')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('the whole team has to agree, and can see who it is waiting for', async ({ browser }) => {
  const contextOptions = { viewport: { width: 360, height: 740 } }
  const { spymaster, guesser, addGuesser, active, find } = await setUpGame({ browser }, { contextOptions })
  const second = await addGuesser('Dora')
  const detail = guesser.locator('#turn-detail')
  const [one, two] = await find(active)
  const word = await guesser.locator('.word').nth(one).textContent()

  await guesser.locator('.tile').nth(one).click()
  await expect(guesser.locator('#toast')).toHaveText('Wait for the clue.')
  await giveClue(spymaster)
  // Or Playwright would scroll to look for a way around it.
  for (const page of [guesser, second]) await expect(page.locator('#new-clue')).toBeHidden()
  await expect(detail).toContainText('Everyone has to pick the same card')
  const boardTop = async () => (await guesser.locator('#board').boundingBox()).y
  const top = await boardTop()

  await guesser.locator('.tile').nth(one).click()
  await expect(detail).toContainText(`1 of 2 for ${word}, waiting for Dora`)
  await second.locator('.tile').nth(two).click()
  await expect(detail).toContainText('Your picks differ')
  expect(await boardTop()).toBe(top)
  await expect(guesser.locator('.flipped')).toHaveCount(0)

  // Dora's phone locks. Nothing flips until Cleo confirms.
  await second.close()
  await expect(detail).toContainText(`All agreed on ${word}. Tap it again to confirm`)
  expect(await boardTop()).toBe(top)
  await expect(guesser.locator('.flipped')).toHaveCount(0)
  await guesser.locator('.tile').nth(one).click()
  await expect(guesser.locator('.tile').nth(one)).toHaveClass(/flipped/)
})

test('losing the connection for a moment keeps your place', async ({ browser }) => {
  const { spymaster, guesser } = await setUpGame({ browser })
  const boardTop = async () => (await spymaster.locator('#board').boundingBox()).y
  const top = await boardTop()
  await spymaster.context().setOffline(true)    // this leaves open web sockets alone
  await spymaster.evaluate(() => window.webSockets.forEach(webSocket => webSocket.close()))
  await expect(guesser.locator('#teams')).toContainText('reconnecting…')
  await expect(spymaster.locator('#connection')).toBeVisible()
  expect(await boardTop(), 'cards must not move under a finger').toBe(top)
  await spymaster.context().setOffline(false)
  await expect(spymaster.locator('#connection')).toBeHidden({ timeout: 15_000 })
  await expect(guesser.locator('#teams')).not.toContainText('reconnecting…')
  await expect(spymaster.locator('#board')).toHaveClass(/key/)
})

test('leaving does not make a spymaster forget the key', async ({ browser }) => {
  const { spymaster } = await setUpGame({ browser })
  await spymaster.getByRole('button', { name: 'Leave' }).click()
  await spymaster.getByRole('button', { name: 'Join room' }).click()
  await expect(spymaster.locator('#board')).toHaveClass(/key/)
})

test('a replaced tab stays out of the game until asked', async ({ browser }) => {
  const { guesser } = await setUpGame({ browser })
  const session = await guesser.evaluate(() => sessionStorage.getItem('clues-for-two.session'))
  const tab = await guesser.context().newPage()
  await tab.addInitScript(value => sessionStorage.getItem('clues-for-two.session') ?? sessionStorage.setItem('clues-for-two.session', value), session)
  await tab.goto(guesser.url())
  await expect(tab.locator('#board')).toBeVisible()
  await expect(guesser.locator('#message-text')).toContainText('another tab')

  await guesser.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await guesser.keyboard.press('Escape')
  await guesser.waitForTimeout(500)
  await expect(guesser.locator('#message-text')).toContainText('another tab')
  await expect(tab.locator('#message')).toBeHidden()

  await guesser.getByRole('button', { name: 'Use this tab instead' }).click()
  await expect(guesser.locator('#board')).toBeVisible()
  await expect(tab.locator('#message-text')).toContainText('another tab')
})

test('moving the mouse counts as being here, but is not reported all the time', async ({ page }) => {
  const reports = []
  const record = data => { if (data?.includes('["active"')) reports.push(data) }
  page.on('request', request => record(request.postData()))
  page.on('websocket', webSocket => webSocket.on('framesent', ({ payload }) => record(String(payload))))
  await page.goto('/')
  await page.getByLabel('Room name').fill(`Room ${Math.random().toString(36).slice(2, 10)}`)
  await join(page, 'Ann', 'Create room')

  const move = async () => { for (let i = 0; i < 5; i++) await page.mouse.move(100 + i * 20, 200) }
  await move()
  await expect.poll(() => reports.length).toBe(1)
  await move()
  await page.waitForTimeout(300)
  expect(reports.length).toBe(1)

  await page.evaluate(() => {
    const now = performance.now.bind(performance)
    performance.now = () => now() + 61_000
  })
  await move()
  await expect.poll(() => reports.length).toBe(2)
})

test('a new clue is shown to everyone, and skipping it does not flip a card', async ({ browser }) => {
  const { spymaster, otherSpymaster, guesser, errors } = await setUpGame({ browser })
  const setHidden = (page, hidden) => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await setHidden(otherSpymaster, true)

  await giveClue(spymaster, 'ocean')
  for (const page of [spymaster, guesser]) {
    await expect(page.locator('#new-clue-text')).toHaveText('OCEAN 2')
    await expect(page.locator('#new-clue')).toBeVisible()
  }
  const { x, y, width, height } = await guesser.locator('.tile').nth(12).boundingBox()
  await guesser.mouse.click(x + width / 2, y + height / 2)
  await expect(guesser.locator('#new-clue')).toBeHidden({ timeout: 500 })
  await expect(spymaster.locator('#new-clue')).toBeHidden()
  await expect(guesser.locator('.tile.flipped')).toHaveCount(0)

  // Whoever was in another tab sees it when they come back.
  await expect(otherSpymaster.locator('#turn-headline')).toHaveText('OCEAN 2')
  await expect(otherSpymaster.locator('#new-clue')).toBeHidden()
  await setHidden(otherSpymaster, false)
  await expect(otherSpymaster.locator('#new-clue')).toBeVisible()
  await expect(otherSpymaster.locator('#new-clue')).toBeHidden()

  // It isn't new after a reload.
  await guesser.reload()
  await expect(guesser.locator('#turn-headline')).toHaveText('OCEAN 2')
  await expect(guesser.locator('#new-clue')).toBeHidden()
  expect(errors).toEqual([])
})

test('everyone but the spymaster is notified of a clue, whichever team it is for', async ({ browser }) => {
  const { spymaster, otherSpymaster, guesser } = await setUpGame({ browser })
  const everyone = [spymaster, otherSpymaster, guesser]
  for (const page of everyone) {
    await page.evaluate(() => {
      window.notifications = []
      window.Notification = class {
        static permission = 'granted'
        static requestPermission = async () => 'granted'
        constructor(title, { body }) { window.notifications.push(body) }
      }
    })
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByLabel(/Notify me/).check()
    await page.getByRole('button', { name: 'Done' }).click()
    await page.evaluate(() => { window.notifications = [] })
  }
  const notifications = page => page.evaluate(() => window.notifications.splice(0).map(text => text.replace(/for \w+:/, 'for a team:')))

  await giveClue(spymaster, 'first')
  await expect(guesser.locator('#turn-headline')).toHaveText('FIRST 2')
  await expect(otherSpymaster.locator('#turn-headline')).toHaveText('FIRST 2')
  expect(await notifications(guesser)).toEqual(['New clue for a team: FIRST 2'])
  expect(await notifications(otherSpymaster)).toEqual(['New clue for a team: FIRST 2'])
  expect(await notifications(spymaster)).toEqual([])

  // The guesser misses the change of turns.
  await guesser.context().setOffline(true)
  await guesser.evaluate(() => window.webSockets.forEach(webSocket => webSocket.close()))
  await spymaster.getByRole('button', { name: 'End turn' }).click()
  await giveClue(otherSpymaster, 'second')
  await expect(spymaster.locator('#turn-headline')).toHaveText('SECOND 2')
  await guesser.context().setOffline(false)
  await expect(guesser.locator('#turn-headline')).toHaveText('SECOND 2', { timeout: 15_000 })
  expect(await notifications(guesser)).toEqual(['New clue for a team: SECOND 2'])
  expect(await notifications(spymaster)).toEqual(['New clue for a team: SECOND 2'])
  expect(await notifications(otherSpymaster)).toEqual(["It's your turn to give a clue."])
})

test('messages wait for each other instead of answering each other', async ({ page }) => {
  await page.goto('/')
  const answers = page.evaluate(async () => {
    const { showMessage } = await import('/js/ui.js')
    return Promise.all([showMessage('First', { cancel: 'No' }), showMessage('Second', { cancel: 'No' }), showMessage('Third')])
  })
  await expect(page.locator('#message-text')).toHaveText('First')
  await page.getByRole('button', { name: 'No' }).click()
  await expect(page.locator('#message-text')).toHaveText('Second')
  await page.getByRole('button', { name: 'OK' }).click()
  await expect(page.locator('#message-text')).toHaveText('Third')
  await page.keyboard.press('Escape')
  await expect(page.locator('#message')).toBeHidden()
  expect(await answers).toEqual([false, true, false])
})

test('blocked or damaged browser storage does not stop anyone from playing', async ({ browser }) => {
  for (const damage of [
    () => { for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { get() { throw new Error('blocked') } }) },
    () => { for (const storage of [localStorage, sessionStorage]) for (const key of ['nickname', 'session', 'browser']) storage.setItem(`clues-for-two.${key}`, '{oops') },
  ]) {
    const page = await (await browser.newContext()).newPage()
    await page.addInitScript(damage)
    await page.goto('/')
    await page.getByLabel('Room name').fill(`Room ${Math.random().toString(36).slice(2, 10)}`)
    await join(page, 'Ann', 'Create room')
  }
})

test('changing your mind between joining and creating still gives a working invite link', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Nickname').fill('Ann')
  const room = `Room ${Math.random().toString(36).slice(2, 10)}`
  await page.getByLabel('Room name').fill(room)
  await page.getByLabel(/Password/).fill('secret')
  // Both clicks happen before the first reply.
  await page.evaluate(() => document.querySelectorAll('#join-form button').forEach(button => button.click()))
  await expect(page.locator('#board')).toBeVisible()
  await page.waitForTimeout(300)
  const invite = new URLSearchParams(new URL(page.url()).hash.slice(1))
  expect([invite.get('room'), invite.get('password')]).toEqual([room, 'secret'])
  await page.reload()
  await expect(page.locator('#board')).toBeVisible()
})

test('a bad invite link says so and leaves you where you are', async ({ browser }) => {
  const { guesser } = await setUpGame({ browser })
  const url = guesser.url()
  await guesser.evaluate(() => { window.location.hash = '#room=nowhere' })
  await guesser.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(guesser.locator('#toast')).toContainText('no room with that name')
  await expect(guesser.locator('#board')).toBeVisible()
  await expect(guesser).toHaveURL(url)
})

test('an invite link works in a tab that is already playing', async ({ browser }) => {
  const [one, two] = [await setUpGame({ browser }), await setUpGame({ browser })]
  const room = await two.guesser.locator('#room-name').textContent()
  await one.guesser.evaluate(url => { window.location.href = url }, two.guesser.url())
  await one.guesser.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(one.guesser.locator('#room-name')).toHaveText(room)
})

test('reloading the page keeps your place', async ({ browser }) => {
  const { spymaster, guesser } = await setUpGame({ browser })
  await spymaster.reload()
  await expect(spymaster.locator('#board')).toHaveClass(/key/)
  await expect(guesser.locator('#teams li')).toHaveCount(3)
})

test('leaving goes back to the lobby, and the invite link still works', async ({ browser }) => {
  const { guesser } = await setUpGame({ browser })
  await guesser.getByRole('button', { name: 'Leave' }).click()
  await expect(guesser.getByLabel('Nickname')).toHaveValue('Cleo')
  await guesser.getByRole('button', { name: 'Join room' }).click()
  await expect(guesser.locator('#board')).toBeVisible()
})

test('errors in the lobby point at the field to fix', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Join room' }).click()
  await expect(page.getByLabel('Nickname')).toBeFocused()
  await expect(page.getByRole('alert')).toHaveText('Enter a nickname.')
  await page.getByLabel('Nickname').fill('Ann')
  await page.getByLabel('Room name').fill('no such room')
  await page.getByRole('button', { name: 'Join room' }).click()
  await expect(page.getByRole('alert')).toContainText('no room with that name')
  await expect(page.getByLabel('Room name')).toBeFocused()
})

test('the timer and other settings are shared with the room', async ({ browser }) => {
  const { spymaster, guesser } = await setUpGame({ browser })
  await guesser.getByRole('button', { name: 'Settings' }).click()
  await guesser.getByLabel('Turn timer').selectOption('90')
  await guesser.getByLabel('The whole team must pick').check()
  await expect(spymaster.locator('#timer-text')).toHaveText(/^1:[23]\d$/)
  await spymaster.getByRole('button', { name: 'Settings' }).click()
  await expect(spymaster.getByLabel('Turn timer')).toHaveValue('90')
  await expect(spymaster.getByLabel('The whole team must pick')).toBeChecked()
})

test('the board can be played with the keyboard', async ({ browser }) => {
  const { spymaster, guesser } = await setUpGame({ browser })
  await giveClue(spymaster)
  await expect(guesser.locator('#turn-headline')).toHaveText('ZZYZX 2')
  await guesser.locator('.tile').first().focus()
  await guesser.keyboard.press('ArrowRight')
  await guesser.keyboard.press('ArrowDown')
  await expect(guesser.locator('.tile').nth(6)).toBeFocused()
  await guesser.keyboard.press('Enter')
  await expect(guesser.locator('.tile').nth(6)).toHaveClass(/flipped/)
})

for (const [device, viewport] of Object.entries({ phone: { width: 360, height: 740 }, laptop: { width: 1280, height: 720 } })) {
  test(`every screen is accessible and fits on a ${device}`, async ({ browser }) => {
    const contextOptions = { viewport, reducedMotion: 'reduce' }
    const check = async page => {
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      expect(violations.map(({ id, nodes }) => [id, nodes.map(node => [node.html, node.failureSummary])])).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
    }
    const lobby = await (await browser.newContext(contextOptions)).newPage()
    await lobby.goto('/')
    await expect(lobby.getByLabel('Nickname')).toBeVisible()
    await check(lobby)

    const { spymaster, guesser, active, find } = await setUpGame({ browser }, { contextOptions })
    await check(spymaster)
    await check(guesser)
    await expect(guesser.getByRole('button', { name: 'End turn' })).toBeInViewport({ ratio: 1 })
    await expect(spymaster.getByRole('button', { name: 'Give clue' })).toBeInViewport({ ratio: 1 })
    const [own] = await find(active)
    await spymaster.locator('.tile').nth(own).click()
    await spymaster.getByLabel('Clue', { exact: true }).fill('zzyzx')
    await spymaster.getByRole('button', { name: 'Give clue' }).click()
    await guesser.locator('.tile').nth(own).click()
    await expect(guesser.locator('.flipped')).toHaveCount(1)
    await check(spymaster)

    // No word may spill over the edge of its card.
    expect(await guesser.locator('.tile').evaluateAll(tiles => tiles
      .filter(tile => tile.querySelector('.word').scrollWidth > tile.clientWidth).length)).toBe(0)

    for (const [button, dialog] of [['Settings', '#settings'], ['How to play', '#help']]) {
      await guesser.getByRole('button', { name: button }).click()
      await expect(guesser.locator(dialog)).toBeVisible()
      await check(guesser)
      await guesser.keyboard.press('Escape')
    }

    await guesser.locator('.tile').nth((await find('death'))[0]).click()
    await expect(guesser.locator('#turn-headline')).toContainText('wins!')
    await check(guesser)
  })
}

for (const [device, viewport] of Object.entries({ phone: { width: 360, height: 740 }, laptop: { width: 1280, height: 720 } })) {
  test(`the admin can see and close a room on a ${device}`, async ({ browser }) => {
    const { guesser, errors } = await setUpGame({ browser }, { nicknames: ['Ann', 'Bob', '<b>Cleo</b>'] })
    const context = await browser.newContext({ viewport, httpCredentials: { username: 'admin', password: 'only for the tests' } })
    const admin = await context.newPage()
    admin.on('pageerror', e => errors.push(e.message))
    await admin.goto('/admin')
    const name = await guesser.locator('#room-name').textContent()
    const room = admin.locator('.room', { hasText: name })
    await expect(room).toContainText('3 of 3 connected')
    await expect(room).toContainText('<b>Cleo</b>')
    const { violations } = await new AxeBuilder({ page: admin }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(violations.map(({ id, nodes }) => [id, nodes.map(node => node.html)])).toEqual([])
    expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)

    admin.once('dialog', dialog => dialog.dismiss())
    await room.getByRole('button').click()
    await expect(room).toBeVisible()
    admin.once('dialog', dialog => dialog.accept())
    await room.getByRole('button').click()
    await expect(room).toHaveCount(0)
    await expect(guesser.locator('#message-text')).toContainText('This room was closed')
    await guesser.getByRole('button', { name: 'OK' }).click()
    await expect(guesser.getByRole('button', { name: 'Create room' })).toBeVisible()
    expect(errors).toEqual([])
  })
}
