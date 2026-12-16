import { Component, Suspense, type ReactNode } from 'react'
import { act, render, screen } from '@testing-library/react'
import { createCore, MemoryTransport } from '../../core/index.ts'
import { CoreProvider } from '../core/CoreProvider.tsx'
import { isChunkLoadError } from './chunk-error.ts'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { lazyModule, lazyScreen } from './lazyScreen.tsx'

const chunkError = () => new TypeError('Failed to fetch dynamically imported module: https://example.org/assets/Settings-abc.js')

class Catch extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  retry = () => this.setState({ error: null })
  override render() {
    if (this.state.error === null) return this.props.children
    return (
      <button type="button" onClick={this.retry}>
        Retry
      </button>
    )
  }
}

describe('isChunkLoadError', () => {
  it('knows the import failures of each browser and of the bundler', () => {
    expect(isChunkLoadError(chunkError())).toBe(true)
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: https://x/a.js'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/index.css'))).toBe(true)
    expect(isChunkLoadError(Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' }))).toBe(true)
  })

  it('leaves other errors alone', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false)
    expect(isChunkLoadError(new Error('render bug'))).toBe(false)
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
  })
})

describe('lazyScreen', () => {
  it('loads the screen again when it is rendered again after a failed load', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    // The network is down until the person retries.
    let online = false
    const Screen = lazyScreen<{ name: string }>(() =>
      online ? Promise.resolve(({ name }: { name: string }) => <h1>{name}</h1>) : Promise.reject(chunkError()),
    )
    render(
      <Catch>
        <Suspense fallback={<p>Loading</p>}>
          <Screen name="Settings" />
        </Suspense>
      </Catch>,
    )
    const retry = await screen.findByRole('button', { name: 'Retry' })
    online = true
    await act(async () => retry.click())
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument()
    spy.mockRestore()
  })
})

describe('lazyModule', () => {
  it('renders a second screen of a loaded module at once, with no placeholder in between', async () => {
    let loads = 0
    const screens = lazyModule(() => {
      loads += 1
      return Promise.resolve({ Link: () => <h1>Opening list</h1>, List: () => <h1>The list</h1> })
    })
    const Link = screens.screen((m) => m.Link)
    const List = screens.screen((m) => m.List)
    const seen: string[] = []
    function Placeholder() {
      seen.push('placeholder')
      return <p>Loading</p>
    }
    const view = render(
      <Suspense fallback={<Placeholder />}>
        <Link />
      </Suspense>,
    )
    expect(await screen.findByRole('heading', { name: 'Opening list' })).toBeInTheDocument()
    const before = seen.length
    view.rerender(
      <Suspense fallback={<Placeholder />}>
        <List />
      </Suspense>,
    )
    // In the same render: the module is there, so the list's screen does not wait for it again.
    expect(screen.getByRole('heading', { name: 'The list' })).toBeInTheDocument()
    expect(seen.length).toBe(before)
    expect(loads).toBe(1)
  })
})

describe('the error screen after a failed code load', () => {
  function Boom({ error }: { error: Error }): never {
    throw error
  }

  function renderWith(error: Error) {
    return render(
      <CoreProvider core={createCore({ dbName: `chunk-${Math.random()}`, transport: new MemoryTransport() })}>
        <ErrorBoundary>
          <Boom error={error} />
        </ErrorBoundary>
      </CoreProvider>,
    )
  }

  it('offers only a reload (no "Try again" that would fail the same way)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    renderWith(chunkError())
    expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeInTheDocument()
    expect(screen.getByText(/Part of Hippo did not load/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload Hippo' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    spy.mockRestore()
    warn.mockRestore()
  })

  it('keeps "Try again" for other render errors', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    renderWith(new Error('render bug'))
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText(/Part of Hippo did not load/)).toBeNull()
    spy.mockRestore()
    warn.mockRestore()
  })
})
