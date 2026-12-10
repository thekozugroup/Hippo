// Reload after another tab upgraded the database (DatabaseUpdatedScreen).

/**
 * Reloads into the newest version. If a newer service worker is waiting (the other tab may have
 * loaded the new code without it), it takes over first: otherwise the reload would bring back this
 * older code, which cannot open the upgraded database, and the screen would come back.
 */
export async function reloadIntoNewest(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    const waiting = reg?.waiting
    if (waiting && navigator.serviceWorker) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 3000)
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            window.clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
        waiting.postMessage({ type: 'SKIP_WAITING' })
      })
    }
  } catch {
    // No service worker here (the Android app, or a browser without one): a plain reload is right.
  }
  window.location.reload()
}
