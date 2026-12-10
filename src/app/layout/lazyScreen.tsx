import { lazy, type ComponentType } from 'react'

export type LazyScreen<P extends object> = ComponentType<P> & { preload: () => Promise<void> }

/**
 * A code-split screen that can be loaded ahead of time. Once loaded it renders
 * directly, without suspending, so a route transition can land on the real
 * screen instead of a loading placeholder.
 *
 * React keeps the error of a lazy component that failed to load and throws it
 * again on every later render. So after a failure the lazy component is made
 * anew: rendering the screen again (the error screen's "Try again") loads it again.
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>): LazyScreen<P> {
  let loaded: ComponentType<P> | null = null
  let promise: Promise<void> | null = null
  const preload = (): Promise<void> => {
    promise ??= load().then(
      (c) => {
        loaded = c
      },
      (e: unknown) => {
        promise = null
        throw e
      },
    )
    return promise
  }
  const makeLazy = () =>
    lazy(async () => {
      try {
        await preload()
      } catch (e) {
        Lazy = makeLazy()
        throw e
      }
      if (!loaded) throw new Error('screen failed to load')
      return { default: loaded }
    })
  let Lazy = makeLazy()
  function Screen(props: P) {
    const C = loaded
    return C ? <C {...props} /> : <Lazy {...props} />
  }
  return Object.assign(Screen, { preload })
}
