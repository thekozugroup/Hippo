import { act, fireEvent, render, screen } from '@testing-library/react'
import { SendingNote } from './GiverScreen.tsx'
import { useNotSent } from './useNotSent.ts'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/**
 * An animation on `el` ends. The test browser has no `AnimationEvent`, and React then listens for
 * the event under its old prefixed name.
 */
// (Told with the animation's name, as a browser tells it: by default the one that takes this line away.)
const animationEnds = (el: Element, name = el.classList.contains('is-swapped') ? 'giver-sending-fade' : 'giver-sending-out') =>
  fireEvent(el, Object.assign(new Event('webkitAnimationEnd', { bubbles: true }), { animationName: name }))

/** The leaving lines' animations run their time and end. */
function ended() {
  act(() => vi.advanceTimersByTime(160))
  for (const leaving of document.querySelectorAll('.giver-sending__line.is-leaving')) animationEnds(leaving)
}

interface Now {
  /** My gifts no sync server has accepted yet. */
  pending?: string[]
  /** Gone out, and the list is being read again before "Sent.". */
  held?: string[]
  /** An action was told these are not sent. */
  told?: string[]
  sent?: number
  unsent?: number
}

/**
 * The two places that say a gift waits, wired as the giver screen wires them: the cards' "Not
 * sent yet" labels (here a list of gift ids) and the screen's line, both from `useNotSent`.
 */
function Both({ pending = [], held = [], told = [], sent = 0, unsent = 0 }: Now) {
  const notSent = useNotSent(pending, { held, told })
  return (
    <>
      <span data-testid="labels">{notSent.claimIds.join(' ')}</span>
      <SendingNote waiting={notSent.claimIds.length > 0} offline={notSent.offline} sent={sent} unsent={unsent} />
    </>
  )
}

/** A list that is open with nothing waiting; `to` shows what happens next. */
function open(first: Now = {}) {
  const view = render(<Both {...first} />)
  return { region: screen.getByRole('status'), to: (now: Now) => view.rerender(<Both {...now} />), unmount: view.unmount }
}
const labels = () => screen.getByTestId('labels').textContent
const NOT_SENT = 'Your gifts are not sent yet. Hippo keeps trying.'
const OFFLINE = 'You are offline. Your gifts are sent when you are back online.'

function goOffline() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  act(() => void window.dispatchEvent(new Event('offline')))
}
function goOnline() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  act(() => void window.dispatchEvent(new Event('online')))
}

describe('SendingNote: gifts waiting for the sync servers', () => {
  it('shows nothing for a send that ends quickly', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(1500))
    to({})
    act(() => vi.advanceTimersByTime(5000))
    expect(region).toBeEmptyDOMElement()
    expect(labels()).toBe('')
  })

  it('appears once a gift has waited a while, with the card\'s label, in a live region that was there all along, and goes when it is sent', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(2999))
    expect(region).toBeEmptyDOMElement()
    expect(labels()).toBe('')
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent(NOT_SENT)
    expect(labels()).toBe('a')
    to({})
    expect(labels()).toBe('')
    // It leaves as a toast does, over the exit time, and is nothing to a screen reader meanwhile.
    const leaving = region.querySelector('.giver-sending__line')
    expect(leaving).toHaveClass('is-leaving')
    expect(leaving).not.toHaveClass('is-swapped')
    expect(leaving).toHaveAttribute('aria-hidden', 'true')
    ended()
    expect(region).toBeEmptyDOMElement()
    // Waiting again starts from nothing: no flash for the next quick send.
    to({ pending: ['a'] })
    expect(region).toBeEmptyDOMElement()
  })

  it('a gift that was waiting when the list opened is said in both places at once', () => {
    const { region } = open({ pending: ['a'] })
    expect(region).toHaveTextContent(NOT_SENT)
    expect(labels()).toBe('a')
  })

  it('once the gifts are sent, says "Sent." in the same place for a moment, and makes way for a gift that waits', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    expect(region).toHaveTextContent(NOT_SENT)
    const waited = region.querySelector('.giver-sending__line')
    to({ sent: 1 })
    // The two lines cross-fade in one place: the wait fades out (and is not read again), "Sent." fades in.
    expect(waited).toHaveClass('is-leaving', 'is-swapped')
    expect(waited).toHaveAttribute('aria-hidden', 'true')
    const sent = region.querySelector('.giver-sending__line--sent')
    expect(sent).toHaveClass('is-swap')
    expect(sent).not.toHaveClass('motion-enter')
    expect(sent).toHaveTextContent(/^Sent\.$/)
    expect(sent?.querySelector('.success-check')).not.toBeNull()
    ended()
    expect(region).toHaveTextContent(/^Sent\.$/)
    // The same element all along, so the check is drawn once and the line does not come in twice.
    expect(region.querySelector('.giver-sending__line--sent')).toBe(sent)
    expect(sent).toHaveClass('is-swap')
    act(() => vi.advanceTimersByTime(2239))
    expect(region).toHaveTextContent(/^Sent\.$/)
    act(() => vi.advanceTimersByTime(1))
    // "Sent." sinks out with the check it has; nothing is drawn again.
    expect(region.querySelector('.giver-sending__line--sent')).toBe(sent)
    expect(sent).toHaveClass('is-leaving')
    expect(sent).not.toHaveClass('is-swapped')
    ended()
    expect(region).toBeEmptyDOMElement()

    // A gift that waits is the news then: the line says that, and "Sent." does not come back after it.
    goOffline()
    to({ pending: ['b'], sent: 1 })
    expect(region).toHaveTextContent(OFFLINE)
    act(() => vi.advanceTimersByTime(3000))
    to({ sent: 1 })
    ended()
    expect(region).toBeEmptyDOMElement()
  })

  it('a leaving line stays until its own animation has ended, and is taken away a moment later where none runs', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    to({ sent: 1 })
    act(() => vi.advanceTimersByTime(2400))
    const sent = region.querySelector('.giver-sending__line--sent')
    expect(sent).toHaveClass('is-leaving')
    // The check inside has animations of its own: their end is not the line's.
    animationEnds(sent!.querySelector('.success-check')!)
    act(() => vi.advanceTimersByTime(200))
    expect(region.querySelector('.giver-sending__line--sent')).toBe(sent)
    // Nor is the end of its coming in, when that is told only after the line began to leave.
    animationEnds(sent!, 'giver-sending-in')
    expect(region.querySelector('.giver-sending__line--sent')).toBe(sent)
    animationEnds(sent!)
    expect(region).toBeEmptyDOMElement()

    // No animation (reduced motion), so no end is reported: the exit time and a little more.
    to({ pending: ['b'], sent: 1 })
    act(() => vi.advanceTimersByTime(3000))
    to({ sent: 1 })
    act(() => vi.advanceTimersByTime(259))
    expect(region.querySelector('.giver-sending__line')).toHaveClass('is-leaving')
    act(() => vi.advanceTimersByTime(1))
    expect(region).toBeEmptyDOMElement()
  })

  it('says "Sent." only as the end of a wait it said: gifts that went out before the line showed get none', () => {
    const { region, to } = open()
    // Refused once, sent with the first retry: the line never showed.
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(2400))
    to({ sent: 1 })
    expect(region).toBeEmptyDOMElement()
    act(() => vi.advanceTimersByTime(5000))
    expect(region).toBeEmptyDOMElement()
    // And with nothing waiting at all.
    to({ sent: 2 })
    expect(region).toBeEmptyDOMElement()
  })

  it('while the list is read again before "Sent.", a line and a label that show stay; ones that never showed are not brought up', () => {
    // The wait was said: it stays through the read, with no flicker, and "Sent." takes its place.
    const first = open()
    first.to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    const waited = first.region.querySelector('.giver-sending__line')
    first.to({ held: ['a'] })
    act(() => vi.advanceTimersByTime(1400))
    expect(first.region.querySelector('.giver-sending__line')).toBe(waited)
    expect(waited).not.toHaveClass('is-leaving')
    expect(first.region).toHaveTextContent(NOT_SENT)
    expect(labels()).toBe('a')
    // The label goes in the render that brings "Sent.".
    first.to({ sent: 1 })
    expect(first.region.querySelector('.giver-sending__line--sent')).toHaveTextContent(/^Sent\.$/)
    expect(labels()).toBe('')
    first.unmount()

    // Refused once, accepted with the first retry at 2.3 s, and the read is slow: at 3 s, when
    // the line would have come, the gift has been sent, so nothing says it has not.
    const quiet = open()
    quiet.to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(2300))
    quiet.to({ held: ['a'] })
    act(() => vi.advanceTimersByTime(1500))
    expect(quiet.region).toBeEmptyDOMElement()
    expect(labels()).toBe('')
    quiet.to({ sent: 1 })
    act(() => vi.advanceTimersByTime(3000))
    expect(quiet.region).toBeEmptyDOMElement()
  })

  it('a gift made during that read gets its own moment in both places: the line and its card never disagree', () => {
    const { region, to } = open()
    /** The line says gifts wait exactly when a card says so. */
    const agree = () => expect(region.querySelector('.giver-sending__line:not(.is-leaving):not(.giver-sending__line--sent)') !== null).toBe(labels() !== '')
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    agree()
    const waited = region.querySelector('.giver-sending__line')
    // "a" has gone out and is read again; half a second in, "b" is pressed and is on its way.
    to({ held: ['a'] })
    act(() => vi.advanceTimersByTime(500))
    to({ pending: ['b'], held: ['a'] })
    expect(labels()).toBe('a')
    agree()
    act(() => vi.advanceTimersByTime(2000))
    expect(labels()).toBe('a')
    // The read is over. "b" has been on its way for 2 s, which is not yet a wait to speak of:
    // the wait that was said ("a") ends with "Sent.", and nothing says "b" is not sent.
    to({ pending: ['b'], sent: 1 })
    expect(labels()).toBe('')
    agree()
    expect(waited).toHaveClass('is-leaving', 'is-swapped')
    expect(region.querySelector('.giver-sending__line--sent')).toHaveClass('is-swap')
    // A second later "b" has waited its 3 s: its card and the line say so in the same render.
    act(() => vi.advanceTimersByTime(999))
    expect(labels()).toBe('')
    agree()
    act(() => vi.advanceTimersByTime(1))
    expect(labels()).toBe('b')
    agree()
    expect(region.querySelector('.giver-sending__line:not(.is-leaving)')).toHaveTextContent(NOT_SENT)
  })

  it('a gift whose send was refused during that read is said at once, and the line that shows stays for it', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    const waited = region.querySelector('.giver-sending__line')
    to({ held: ['a'] })
    act(() => vi.advanceTimersByTime(500))
    to({ pending: ['b'], held: ['a'], told: ['b'] })
    expect(labels()).toBe('b a')
    // The read is over and "b" still waits: "Sent." waits for it, and the words stay as they are.
    act(() => vi.advanceTimersByTime(500))
    to({ pending: ['b'], told: ['b'] })
    expect(labels()).toBe('b')
    expect(region.querySelector('.giver-sending__line')).toBe(waited)
    expect(waited).not.toHaveClass('is-leaving')
    expect(region).toHaveTextContent(NOT_SENT)
    // "Sent." said for other gifts while one still waits does not show, now or when that one has gone out.
    to({ pending: ['b'], told: ['b'], sent: 1 })
    expect(region.querySelector('.giver-sending__line--sent')).toBeNull()
    to({ held: ['b'], sent: 1 })
    expect(region.querySelector('.giver-sending__line')).toBe(waited)
    to({ sent: 2 })
    expect(region.querySelector('.giver-sending__line--sent')).toHaveTextContent(/^Sent\.$/)
  })

  it('takes "Sent." back at once when the gifts turn out not to count', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    to({ sent: 1 })
    act(() => vi.advanceTimersByTime(300))
    expect(region).toHaveTextContent(/^Sent\.$/)
    to({ sent: 1, unsent: 1 })
    expect(region.querySelector('.giver-sending__line')).toHaveClass('is-leaving')
    ended()
    expect(region).toBeEmptyDOMElement()
    act(() => vi.advanceTimersByTime(5000))
    expect(region).toBeEmptyDOMElement()
  })

  it('"Sent." taken back while the waiting line is still fading out: both lines finish, and neither is cut', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    const waited = region.querySelector('.giver-sending__line')
    to({ sent: 1 })
    act(() => vi.advanceTimersByTime(50))
    to({ sent: 1, unsent: 1 })
    const sent = region.querySelector('.giver-sending__line--sent')
    expect(region.querySelectorAll('.giver-sending__line')).toHaveLength(2)
    expect(waited).toHaveClass('is-leaving', 'is-swapped')
    expect(sent).toHaveClass('is-leaving')
    // Each goes at the end of its own animation.
    act(() => vi.advanceTimersByTime(110))
    animationEnds(waited!)
    expect([...region.querySelectorAll('.giver-sending__line')]).toEqual([sent])
    act(() => vi.advanceTimersByTime(50))
    animationEnds(sent!)
    expect(region).toBeEmptyDOMElement()
  })

  it('says when the browser is offline, at once and in both places: nothing is on its way that could still arrive', () => {
    goOffline()
    const { region, to } = open()
    to({ pending: ['a'] })
    expect(region).toHaveTextContent(OFFLINE)
    expect(labels()).toBe('a')
  })

  it('back online, nothing changes in either place for the moment the gifts take to go out, and "Sent." ends it', () => {
    goOffline()
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    const waited = region.querySelector('.giver-sending__line')
    goOnline()
    // Still the same words while the gift is being sent: the label does not leave before the line does.
    expect(region).toHaveTextContent(OFFLINE)
    expect(labels()).toBe('a')
    act(() => vi.advanceTimersByTime(500))
    expect(region).toHaveTextContent(OFFLINE)
    expect(labels()).toBe('a')
    // It went out, and the list is read again. That read ends after the 3 s at which a gift
    // still waiting would be told "not sent yet": this one is not waiting, so the words stay.
    to({ held: ['a'] })
    act(() => vi.advanceTimersByTime(2600))
    expect(region.querySelector('.giver-sending__line')).toBe(waited)
    expect(waited).not.toHaveClass('is-leaving')
    expect(region).toHaveTextContent(OFFLINE)
    expect(region).not.toHaveTextContent('not sent yet')
    expect(labels()).toBe('a')
    to({ sent: 1 })
    expect(labels()).toBe('')
    expect(region.querySelector('.giver-sending__line--sent')).toHaveTextContent(/^Sent\.$/)
    ended()
    expect(region).toHaveTextContent(/^Sent\.$/)
  })

  it('back online and still not sent after a while: the label stays as it is, and the line\'s words cross-fade to "not sent yet"', () => {
    goOffline()
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    const offline = region.querySelector('.giver-sending__line')
    goOnline()
    act(() => vi.advanceTimersByTime(2999))
    expect(region).toHaveTextContent(OFFLINE)
    expect(labels()).toBe('a')
    act(() => vi.advanceTimersByTime(1))
    // The card never lost its line and got it back; only the reason in the screen's line changes.
    expect(labels()).toBe('a')
    expect(offline).toHaveClass('is-leaving', 'is-swapped')
    expect(offline).toHaveAttribute('aria-hidden', 'true')
    const waiting = region.querySelector('.giver-sending__line:not(.is-leaving)')
    expect(waiting).toHaveTextContent(NOT_SENT)
    expect(waiting).toHaveClass('is-swap')
    ended()
    expect(region).toHaveTextContent(new RegExp(`^${NOT_SENT.replaceAll('.', '\\.')}$`))
  })

  it('going offline while a gift waits: the words cross-fade to the new reason, and are not changed in place', () => {
    const { region, to } = open()
    to({ pending: ['a'] })
    act(() => vi.advanceTimersByTime(3000))
    const waiting = region.querySelector('.giver-sending__line')
    expect(waiting).toHaveTextContent(NOT_SENT)
    goOffline()
    expect(waiting).toHaveTextContent(NOT_SENT)
    expect(waiting).toHaveClass('is-leaving', 'is-swapped')
    const offline = region.querySelector('.giver-sending__line:not(.is-leaving)')
    expect(offline).toHaveTextContent(OFFLINE)
    expect(offline).toHaveClass('is-swap')
    expect(labels()).toBe('a')
    ended()
    expect(region.querySelectorAll('.giver-sending__line')).toHaveLength(1)
  })

  it('back online with nothing that waited: the next gift gets its moment to go out, like any other', () => {
    goOffline()
    const { region, to } = open()
    goOnline()
    act(() => vi.advanceTimersByTime(200))
    to({ pending: ['a'] })
    expect(region).toBeEmptyDOMElement()
    expect(labels()).toBe('')
    act(() => vi.advanceTimersByTime(3000))
    expect(region).toHaveTextContent(NOT_SENT)
    expect(labels()).toBe('a')
  })

  it('is outside the page, so it moves nothing when it comes or goes', () => {
    const { container } = render(
      <main>
        <SendingNote waiting />
      </main>,
    )
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(screen.getByRole('status').parentElement).toBe(document.body)
  })

  it('gives the page room for it, keeps that room when it goes, and takes it away with the list', () => {
    const root = document.documentElement
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 55.5 } as DOMRect)
    const { rerender, unmount } = render(<SendingNote waiting={false} />)
    expect(root.dataset.endRoom).toBeUndefined()
    rerender(<SendingNote waiting />)
    // The line's height, rounded up: the end of the page and a focused control stay clear of it.
    expect(root.dataset.endRoom).toBe('')
    expect(root.style.getPropertyValue('--end-room')).toBe('56px')
    // The gifts went out. The room stays, so the page does not move under someone at its end.
    rerender(<SendingNote waiting={false} />)
    ended()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(root.style.getPropertyValue('--end-room')).toBe('56px')
    unmount()
    expect(root.dataset.endRoom).toBeUndefined()
    expect(root.style.getPropertyValue('--end-room')).toBe('')
  })
})
