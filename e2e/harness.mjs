// Minimal end-to-end harness: a test registry, the mock relay (in process,
// so tests can inspect the filters it received), the built app served by
// `vite preview` under a sub-path, and Playwright's Chromium.
//
// `@playwright/test` is not installed, so tests are plain async functions
// using node:assert. `playwright` is resolved like `require` would (a global
// install works), falling back to `playwright-core`.

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

export function loadPlaywright() {
  try {
    return require('playwright')
  } catch {
    return require('playwright-core')
  }
}

/** @type {{ name: string, fn: (ctx: any) => Promise<void> }[]} */
export const tests = []
export function test(name, fn) {
  tests.push({ name, fn })
}

/**
 * Reads state an earlier test made (`key` may be dotted, like 'fx.link'). When that test failed or
 * was filtered out, this fails at once and says what is missing, instead of a TypeError later.
 */
export function need(state, key, maker) {
  const value = key.split('.').reduce((v, k) => (v === undefined || v === null ? undefined : v[k]), state)
  if (value === undefined || value === null) throw new Error(`missing prerequisite: state.${key}, made by the test "${maker}", which failed or did not run`)
  return value
}

/**
 * Resolves once no route transition is playing (the app clears html[data-nav-dir] when the latest
 * one ends). While one plays, the browser hit-tests its snapshot: a tap is replayed on the real
 * control, but a drag that starts then has nothing to drag.
 */
export function transitionDone(page) {
  return page.waitForFunction(() => document.documentElement.dataset.navDir === undefined)
}

/**
 * Resolves once finite animations (a note rising in, a toast fading) have finished: axe measures
 * contrast on the frame it sees, and a half-faded line is not what people read.
 */
export function animationsDone(page) {
  // Under reduced motion every element has a near-zero transition on every property (base.css), so
  // a change to an inherited value (the text colour, when the colour scheme changes) moves down the
  // tree one element per frame: each child starts its own transition when its parent's ends. Wait
  // until two frames in a row have no finite animation, not only for the ones running now.
  return page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()))
    // Still playing: one that has finished but keeps its last frame (fill forwards) stays listed.
    const live = () =>
      document.getAnimations().filter((a) => a.timeline === document.timeline && a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
    // Looked at once a frame, and not awaited through `finished`: an animation whose element is
    // taken out of the page while it plays (a skeleton fading in as its content arrives) leaves
    // the list, but its `finished` promise never settles, and a wait on it would never end.
    for (let quiet = 0, rounds = 0; quiet < 2 && rounds < 1200; rounds++) {
      quiet = live().length > 0 ? 0 : quiet + 1
      await frame()
    }
  })
}

/**
 * On a list's page, the button that gives the list a link of its own (under "Share on its own",
 * opened first if it is closed). Lists are on the wishlist by default; tests of a list's own link
 * share it this way.
 */
export async function ownLinkButton(page) {
  const area = page.locator('.list-own')
  const open = area.getByRole('button', { name: 'Share on its own' })
  await open.waitFor()
  if ((await open.getAttribute('aria-expanded')) !== 'true') await open.click()
  return area.getByRole('button', { name: 'Make its own link' })
}

export const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const SUBPATH = '/hippo/'

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

/**
 * Timing stress for finding races (never set in CI): every page the tests open gets
 *   HIPPO_E2E_CPU=<n>         CPU throttling by a factor of n (Chromium, through CDP),
 *   HIPPO_E2E_NET_MS=<ms>     that much extra latency on each of the page's own HTTP requests,
 * and HIPPO_E2E_RELAY_MS=<ms> (read in run.mjs) delays every mock relay answer by that much.
 */
export function stressFromEnv(env = process.env) {
  const num = (v) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)
  return { cpu: num(env.HIPPO_E2E_CPU), netMs: num(env.HIPPO_E2E_NET_MS), relayMs: num(env.HIPPO_E2E_RELAY_MS) }
}

/** Applies `stressFromEnv` CPU and network settings to every page of every context `browser` makes. */
export function applyStress(browser, { cpu, netMs }) {
  if (!cpu && !netMs) return
  const slow = async (page) => {
    try {
      const cdp = await page.context().newCDPSession(page)
      if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu })
      if (netMs) {
        await cdp.send('Network.enable')
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: netMs, downloadThroughput: -1, uploadThroughput: -1 })
      }
    } catch {
      // A page that closed at once (a download) needs no throttling.
    }
  }
  const newContext = browser.newContext.bind(browser)
  browser.newContext = async (...args) => {
    const context = await newContext(...args)
    const newPage = context.newPage.bind(context)
    const done = new WeakSet()
    context.newPage = async () => {
      const page = await newPage()
      done.add(page)
      await slow(page)
      return page
    }
    context.on('page', (page) => {
      if (!done.has(page)) void slow(page)
    })
    return context
  }
}

/** Starts `vite preview` for dist/ under SUBPATH; resolves once it answers. */
export async function startPreview(port) {
  const child = spawn(process.execPath, [ROOT + 'node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--base', SUBPATH], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (d) => (output += d))
  child.stderr.on('data', (d) => (output += d))
  process.once('exit', () => child.kill('SIGTERM'))
  const url = `http://127.0.0.1:${port}${SUBPATH}`
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(url)
      if (res.ok) return { url, stop: () => child.kill('SIGTERM') }
    } catch {
      // not up yet
    }
    if (child.exitCode !== null) throw new Error(`vite preview exited:\n${output}`)
    await new Promise((r) => setTimeout(r, 100))
  }
  child.kill('SIGTERM')
  throw new Error(`vite preview did not start:\n${output}`)
}

/**
 * Every page starts as a site without an owner, whatever the build was made with (a copy's
 * hippo.config.json or HIPPO_OWNER on GitHub Pages), so the suite tests the same thing everywhere.
 * A test that wants an owner opens a page with `?owner=<id>` (the loopback stand-in, kept for the
 * tab), which this never overwrites.
 */
export function unownedByDefault(browser) {
  const newContext = browser.newContext.bind(browser)
  browser.newContext = async (...args) => {
    const context = await newContext(...args)
    await context.addInitScript(() => {
      try {
        if (!sessionStorage.getItem('hippo:owner-test')) sessionStorage.setItem('hippo:owner-test', 'none')
      } catch {
        // about:blank and downloads have no storage
      }
    })
    return context
  }
}
