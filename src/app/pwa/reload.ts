// Loading the site's newest build into this page (after the owner's redeploy, PRD FR-31): ask the
// service worker for an update, let a waiting one take over, then reload. Without a service worker
// (or when it does not answer in time) a plain reload. Only called where nothing typed can be lost.

/** The new service worker once it is installed, or null when there is none (or it takes too long). */
function installed(reg: ServiceWorkerRegistration, ms: number): Promise<ServiceWorker | null> {
  if (reg.waiting) return Promise.resolve(reg.waiting)
  const sw = reg.installing
  if (!sw) return Promise.resolve(null)
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(reg.waiting ?? null), ms)
    sw.addEventListener('statechange', () => {
      if (sw.state === 'installed' || sw.state === 'redundant') {
        clearTimeout(timer)
        resolve(sw.state === 'installed' ? sw : null)
      }
    })
  })
}

let reloading = false

export async function reloadIntoNewBuild(): Promise<void> {
  if (reloading) return
  reloading = true
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    if (reg) {
      await reg.update().catch(() => undefined)
      const waiting = await installed(reg, 8000)
      if (waiting) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })
          waiting.postMessage({ type: 'SKIP_WAITING' })
          setTimeout(resolve, 4000)
        })
      }
    }
  } catch {
    // Reload anyway.
  }
  window.location.reload()
}
