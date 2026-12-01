// The hero stays put while the page scrolls: the sheet slides up over it, then its content scrolls
// on. A hero control reached with the keyboard while covered brings the page back to the top.
import assert from 'node:assert/strict'
import { test, transitionDone } from './harness.mjs'
import { assertNoProblems, newUser, skipSetup } from './flows.test.mjs'

const places = (page) =>
  page.evaluate(() => {
    const top = document.querySelector('.screen__top').getBoundingClientRect()
    const sheet = document.querySelector('.screen__sheet').getBoundingClientRect()
    return { heroTop: Math.round(top.top), heroBottom: Math.round(top.bottom), sheetTop: Math.round(sheet.top), y: Math.round(window.scrollY) }
  })
const scrollTo = async (page, y) => {
  await page.evaluate((to) => window.scrollTo(0, to), y)
  await page.waitForFunction((to) => Math.abs(window.scrollY - to) < 2, y)
}

for (const [label, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['computer', { width: 1440, height: 900 }],
]) {
  test(`scroll: on a ${label} the hero stays put and the sheet slides up over it`, async ({ browser, relay, baseUrl, state }) => {
    const u = await newUser(browser, relay, `scroll-${label}`, state)
    await u.page.setViewportSize(viewport)
    await u.page.goto(baseUrl)
    await skipSetup(u.page)
    await u.page.goto(baseUrl + '#/settings')
    await u.page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor()
    await u.page.waitForFunction(() => document.documentElement.scrollHeight > window.innerHeight * 2)
    await transitionDone(u.page)

    const rest = await places(u.page)
    assert.equal(rest.heroTop, 0)
    assert.equal(rest.sheetTop, rest.heroBottom, 'at rest the sheet starts where the hero ends')

    // Part of the way: the hero has not moved, the sheet has, by exactly the scroll distance.
    const part = Math.round(rest.heroBottom / 2)
    await scrollTo(u.page, part)
    const mid = await places(u.page)
    assert.equal(mid.heroTop, 0, 'the hero stays at the top')
    assert.equal(mid.heroBottom, rest.heroBottom, 'the hero keeps its size')
    assert.equal(mid.sheetTop, rest.sheetTop - part, 'the sheet moved up over the hero')

    // Past the hero: the sheet fills the window and its content keeps scrolling.
    await scrollTo(u.page, rest.heroBottom + 400)
    const far = await places(u.page)
    assert.equal(far.heroTop, 0)
    assert.ok(far.sheetTop < 0, 'the sheet fills the window')
    const covered = await u.page.evaluate(() => {
      const el = document.elementFromPoint(window.innerWidth / 2, 40)
      return el === null ? 'none' : el.closest('.screen__sheet') !== null ? 'sheet' : `${el.tagName}.${el.className} in ${el.parentElement?.className}`
    })
    assert.equal(covered, 'sheet', 'the sheet, not the hero, is at the top of the window')

    // The hero's link is behind the sheet now. Reached with the keyboard, it comes back into view.
    await u.page.evaluate(() => document.querySelector('.screen__sheet a[href], .screen__sheet button, .screen__sheet input')?.focus())
    await u.page.keyboard.press('Shift+Tab')
    await u.page.waitForFunction(() => document.activeElement?.closest('.screen__top') !== null || window.scrollY === 0)
    if (await u.page.evaluate(() => document.activeElement?.closest('.screen__top') !== null)) {
      await u.page.waitForFunction(() => window.scrollY === 0)
    }
    assertNoProblems(u.problems)
    await u.context.close()
  })
}
