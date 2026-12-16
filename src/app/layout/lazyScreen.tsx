import { lazy, type ComponentType } from 'react'

export type LazyScreen<P extends object> = ComponentType<P> & { preload: () => Promise<void> }

export interface LazyModule<M> {
  preload: () => Promise<void>
  /** One of the module's screens. All of them are loaded once the module is. */
  screen: <P extends object>(pick: (m: M) => ComponentType<P>) => LazyScreen<P>
}

/**
 * A code-split module of screens that can be loaded ahead of time. Once it is loaded, each of
 * its screens renders directly, without suspending, so a route transition can land on the real
 * screen instead of a loading placeholder. That holds between two screens of one module too (a
 * link's screen that goes on to the list's screen): the second never shows the placeholder.
 *
 * React keeps the error of a lazy component that failed to load and throws it
 * again on every later render. So after a failure the lazy component is made
 * anew: rendering the screen again (the error screen's "Try again") loads it again.
 */
export function lazyModule<M>(load: () => Promise<M>): LazyModule<M> {
  let loaded: { m: M } | null = null
  let promise: Promise<void> | null = null
  const preload = (): Promise<void> => {
    promise ??= load().then(
      (m) => {
        loaded = { m }
      },
      (e: unknown) => {
        promise = null
        throw e
      },
    )
    return promise
  }
  function screen<P extends object>(pick: (m: M) => ComponentType<P>): LazyScreen<P> {
    const makeLazy = () =>
      lazy(async () => {
        try {
          await preload()
        } catch (e) {
          Lazy = makeLazy()
          throw e
        }
        if (!loaded) throw new Error('screen failed to load')
        return { default: pick(loaded.m) }
      })
    let Lazy = makeLazy()
    function Screen(props: P) {
      if (loaded) {
        const C = pick(loaded.m)
        return <C {...props} />
      }
      return <Lazy {...props} />
    }
    return Object.assign(Screen, { preload })
  }
  return { preload, screen }
}

/** A module with one screen (see `lazyModule`). */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>): LazyScreen<P> {
  return lazyModule(load).screen((c) => c)
}
