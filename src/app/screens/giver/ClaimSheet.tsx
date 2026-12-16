import { useRef, useState, type FormEvent } from 'react'
import { BottomSheet, Button, Checkbox, MoneyField, TextField, Thumb } from '../../../ui/index.ts'
import { LIMITS, type ClaimActionResult, type ClaimRow, type GiverItemView, type GiverListSession, type OnLocalClaim } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { moneyInputValue, moneyText, parseMoneyInput, priceExample, safeUrl } from '../../lib/format.ts'
import { actionErrorMessage, claimResultMessage, isCounted, localResultMessage } from './giverText.ts'
import { haptic } from '../../native/index.ts'

export type SheetRequest =
  | { mode: 'claim'; view: GiverItemView }
  | { mode: 'pledge'; view: GiverItemView }
  | { mode: 'cover'; view: GiverItemView }
  | { mode: 'edit'; view: GiverItemView; row: ClaimRow }
  | { mode: 'withdraw'; title: string; claimId: string; itemId: string }
  | { mode: 'nickname'; current?: string }

function sheetTitle(r: SheetRequest): string {
  switch (r.mode) {
    case 'claim':
      return 'Get this gift'
    case 'pledge':
      return 'Chip in'
    case 'cover':
      return 'Cover the rest'
    case 'edit':
      return r.row.kind === 'full' ? 'Change how many' : 'Change your amount'
    case 'withdraw':
      return 'Take this back?'
    case 'nickname':
      return 'Your name on this list'
  }
}

function sheetDescription(r: SheetRequest): string {
  switch (r.mode) {
    case 'claim':
    case 'pledge':
    case 'cover':
    case 'edit':
      return r.view.item.title
    case 'withdraw':
      return `${r.title}. Others will see it as open again.`
    case 'nickname':
      return 'Friends with the link see it next to your gifts.'
  }
}

function Body({ request, session, onDone }: { request: SheetRequest; session: GiverListSession; onDone: (succeeded: boolean) => void }) {
  const notify = useNotify()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const view = 'view' in request ? request.view : null
  const state = view?.state
  const price = view?.item.price
  const editRow = request.mode === 'edit' ? request.row : null
  // Once the owner closes contributions, a pledge may be lowered but not raised.
  const pledgeCap = editRow?.kind === 'pledge' && view && !view.item.allowContributions ? editRow.amount : undefined

  const maxQty = request.mode === 'claim' ? (state?.remainingQuantity ?? 1) : editRow?.kind === 'full' ? (state?.remainingQuantity ?? 0) + editRow.quantity : 1
  const [qty, setQty] = useState(String(editRow?.kind === 'full' ? editRow.quantity : 1))
  const [amount, setAmount] = useState(editRow?.amount ? moneyInputValue(editRow.amount) : '')
  const [nickname, setNickname] = useState(request.mode === 'nickname' ? (request.current ?? '') : '')
  const [applyExisting, setApplyExisting] = useState(true)

  // A gift marked (Android app only): a light tap once other devices will count it.
  const counts = request.mode === 'claim' || request.mode === 'pledge' || request.mode === 'cover'
  // What the giver was told when the action was saved and judged on this device. From then on
  // the sheet is closed and sending goes on behind it, so nobody waits on a slow sync server.
  const told = useRef<string | null>(null)
  const tell = (message: string, counted: boolean) => {
    told.current = message
    onDone(true)
    notify(message)
    if (counts && counted) haptic('confirm')
  }
  const local =
    (ok: string): OnLocalClaim =>
    ({ outcome }) => {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false
      tell(localResultMessage(outcome, ok, !offline), !offline && outcome.kind === 'counted')
    }
  // Sending has ended. Say so only when it changes what the giver was told.
  const finish = (results: ClaimActionResult[], ok: string) => {
    const message = claimResultMessage(results, ok)
    if (told.current === null) tell(message, isCounted(results))
    else if (message !== told.current) notify(message)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setError(undefined)
    try {
      setBusy(true)
      const title = view?.item.title ?? ''
      switch (request.mode) {
        case 'claim': {
          const q = Number(qty)
          if (!Number.isSafeInteger(q) || q < 1 || q > maxQty) {
            setError(`Choose a number from 1 to ${maxQty}.`)
            break
          }
          const ok = `You are getting ${title}.`
          finish([await session.claim(request.view.item.id, q, local(ok))], ok)
          break
        }
        case 'pledge': {
          if (!price) break
          const m = parseMoneyInput(amount, price.currency)
          if (!m) {
            setError(`Enter an amount like ${priceExample(price.currency)}.`)
            break
          }
          const ok = `You chipped in ${moneyText(m)}.`
          finish([await session.pledge(request.view.item.id, m.amount, local(ok))], ok)
          break
        }
        case 'cover': {
          const ok = `${title} is now covered.`
          finish([await session.coverTheRest(request.view.item.id, local(ok))], ok)
          break
        }
        case 'edit': {
          if (request.row.kind === 'full') {
            const q = Number(qty)
            if (!Number.isSafeInteger(q) || q < 1 || q > maxQty) {
              setError(`Choose a number from 1 to ${maxQty}.`)
              break
            }
            finish([await session.updateClaim(request.row.claimId, { quantity: q }, local('Updated.'))], 'Updated.')
          } else {
            const currency = request.row.amount?.currency ?? price?.currency
            const m = currency ? parseMoneyInput(amount, currency) : undefined
            if (!m) {
              setError(`Enter an amount like ${priceExample(currency ?? 'USD')}.`)
              break
            }
            if (pledgeCap && m.amount > pledgeCap.amount) {
              setError(`Contributions are closed: you can only lower yours (up to ${moneyText(pledgeCap)}).`)
              break
            }
            const ok = `Updated to ${moneyText(m)}.`
            finish([await session.updateClaim(request.row.claimId, { amount: m.amount }, local(ok))], ok)
          }
          break
        }
        case 'withdraw': {
          const ok = 'Taken back. Others see it as open again.'
          finish([await session.withdraw(request.claimId, local(ok))], ok)
          break
        }
        case 'nickname': {
          const n = nickname.trim()
          const ok = n ? `Friends now see you as ${n}.` : 'Friends now see you as Someone.'
          finish(await session.setNickname(n || undefined, { applyToExisting: applyExisting, onSaved: () => tell(ok, false) }), ok)
          break
        }
      }
    } catch (err) {
      // Once the sheet has closed there is no form to show the problem in.
      if (told.current === null) setError(actionErrorMessage(err))
      else notify(actionErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="app-stack" onSubmit={(e) => void submit(e)} noValidate>
      {request.mode === 'claim' ? (
        maxQty > 1 ? (
          <TextField
            label="How many will you get?"
            type="number"
            inputMode="numeric"
            min={1}
            max={maxQty}
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            hint={`${maxQty} still wanted.`}
            {...(error ? { error } : {})}
          />
        ) : null
      ) : null}

      {request.mode === 'pledge' && price ? (
        <MoneyField
          label="Your amount"
          currency={price.currency}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="20"
          hint={state?.remainingAmount !== undefined ? `${moneyText({ amount: state.remainingAmount, currency: price.currency })} still needed. Settle up between yourselves.` : undefined}
          {...(error ? { error } : {})}
        />
      ) : null}

      {request.mode === 'cover' && state?.remainingAmount !== undefined && price ? (
        <p className="app-note">
          {`You will cover the remaining ${moneyText({ amount: state.remainingAmount, currency: price.currency })}.`}
        </p>
      ) : null}

      {request.mode === 'edit' ? (
        request.row.kind === 'full' ? (
          <TextField
            label="How many will you get?"
            type="number"
            inputMode="numeric"
            min={1}
            max={maxQty}
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            hint={`Up to ${maxQty}.`}
            {...(error ? { error } : {})}
          />
        ) : (
          <MoneyField
            label="Your amount"
            currency={request.row.amount?.currency ?? price?.currency ?? 'USD'}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            {...(pledgeCap ? { hint: 'Contributions are closed: you can lower your amount, not raise it.' } : {})}
            {...(error ? { error } : {})}
          />
        )
      ) : null}

      {request.mode === 'nickname' ? (
        <>
          <TextField
            label="Nickname"
            value={nickname}
            maxLength={LIMITS.nickname}
            placeholder="Someone"
            autoComplete="nickname"
            onChange={(e) => setNickname(e.target.value)}
            hint="Leave empty to appear as Someone."
            {...(error ? { error } : {})}
          />
          <Checkbox label="Also show it on my earlier gifts" checked={applyExisting} onChange={(e) => setApplyExisting(e.target.checked)} />
        </>
      ) : null}

      {error && (request.mode === 'cover' || request.mode === 'withdraw' || (request.mode === 'claim' && maxQty <= 1)) ? (
        <p className="field__error" role="alert">
          {error}
        </p>
      ) : null}

      <Button type="submit" variant={request.mode === 'withdraw' ? 'danger' : 'primary'} fullWidth loading={busy}>
        {request.mode === 'claim'
          ? "I'll get this"
          : request.mode === 'pledge'
            ? 'Chip in'
            : request.mode === 'cover'
              ? 'Cover the rest'
              : request.mode === 'withdraw'
                ? 'Take it back'
                : 'Save'}
      </Button>
    </form>
  )
}

export interface ClaimSheetProps {
  request: SheetRequest | null
  session: GiverListSession
  /** `succeeded` is true when the action was saved (the caller moves focus to the wish's card). */
  onClose: (succeeded: boolean) => void
}

export function ClaimSheet({ request, session, onClose }: ClaimSheetProps) {
  // Keep the last request so the title stays put while the sheet closes;
  // `n` remounts the form for every new request.
  const [track, setTrack] = useState<{ current: SheetRequest | null; shown: SheetRequest | null; n: number }>({ current: request, shown: request, n: 0 })
  // The body stays too, so the sheet leaves whole instead of emptying first.
  if (request !== track.current) setTrack({ current: request, shown: request ?? track.shown, n: request ? track.n + 1 : track.n })
  const shown = request ?? track.shown
  return (
    <BottomSheet
      open={request !== null}
      onClose={() => onClose(false)}
      title={shown ? sheetTitle(shown) : ''}
      {...(shown ? { description: sheetDescription(shown) } : {})}
      // The wish's picture comes along from its card, so it is plain which wish the sheet is about.
      {...(shown && 'view' in shown ? { media: <Thumb name={shown.view.item.title} src={safeUrl(shown.view.item.imageUrl)} size="md" /> } : {})}
    >
      {shown ? <Body key={track.n} request={shown} session={session} onDone={onClose} /> : null}
    </BottomSheet>
  )
}
