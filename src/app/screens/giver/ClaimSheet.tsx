import { useState, type FormEvent } from 'react'
import { Button, TextField, Thumb } from '../../../ui/index.ts'
import { BottomSheet } from '../../../ui/components/BottomSheet.tsx'
import { MoneyField } from '../../../ui/components/MoneyField.tsx'
import { Checkbox } from '../../../ui/components/Checkbox.tsx'
import { isHippoError, LIMITS, type ClaimRow, type GiverItemView, type GiverListSession } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { moneyInputValue, moneyText, parseMoneyInput, priceExample, safeUrl } from '../../lib/format.ts'
import { actionErrorMessage, coveredMessage, takeBackQuestion, takenBack, unavailableMessage, type TakeBack } from './giverText.ts'
import { claimFeedback, type ClaimFeedback, type ClaimFeedbackOptions, type SentWatch } from './claimFeedback.ts'
import { haptic } from '../../native/index.ts'

export type SheetRequest =
  | { mode: 'claim'; view: GiverItemView }
  | { mode: 'pledge'; view: GiverItemView }
  | { mode: 'cover'; view: GiverItemView }
  | { mode: 'edit'; view: GiverItemView; row: ClaimRow }
  /** `what`: what taking it back changes for others, as the opener saw the gift (`takeBackOf`). */
  | { mode: 'withdraw'; title: string; claimId: string; itemId: string; what: TakeBack }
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
      return takeBackQuestion(r.what, r.title)
    case 'nickname':
      return 'Friends with the link see it next to your gifts.'
  }
}

function Body({ request, session, sent, onDone }: { request: SheetRequest; session: GiverListSession; sent: SentWatch; onDone: (succeeded: boolean) => void }) {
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

  // A gift marked (Android app only): a light tap as soon as this device judges that other devices will count it.
  const counts = request.mode === 'claim' || request.mode === 'pledge' || request.mode === 'cover'
  // What the giver is told, and when (claimFeedback.ts). The first message closes the sheet: the
  // action is saved and judged on this device, and sending goes on behind it, so nobody waits on
  // a slow sync server.
  // A gift marked or changed shows on its card as the sheet leaves (the pill, the line, the dots),
  // so its plain success is only said to screen readers. Taking a gift back and a new name leave
  // nothing on a card to see, and say what follows for others: those are shown.
  const onCard = request.mode === 'claim' || request.mode === 'pledge' || request.mode === 'cover' || request.mode === 'edit'
  const feedback = (ok: string, more: Partial<Pick<ClaimFeedbackOptions, 'offline' | 'afterError'>> = {}, news = false): ClaimFeedback =>
    claimFeedback({
      ok,
      ...(view ? { title: view.item.title } : {}),
      ...more,
      notify,
      sent,
      first: (message, counted, plain) => {
        onDone(true)
        notify(message, { quiet: onCard && plain && !news })
        if (counts && counted) haptic('confirm')
      },
    })

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setError(undefined)
    let fb: ClaimFeedback | null = null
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
          fb = feedback(`You are getting ${title}.`)
          fb.finish([await session.claim(request.view.item.id, q, fb.local)])
          break
        }
        case 'pledge': {
          if (!price) break
          const m = parseMoneyInput(amount, price.currency)
          if (!m) {
            setError(`Enter an amount like ${priceExample(price.currency)}.`)
            break
          }
          fb = feedback(`You chipped in ${moneyText(m)}.`)
          fb.finish([await session.pledge(request.view.item.id, m.amount, fb.local)])
          break
        }
        case 'cover': {
          // The sheet shows the rest as it was when it opened; what is covered is the rest as it is
          // now. A different amount than the sheet showed is news, so it is named and shown.
          const rest = session.getSnapshot().items.find((v) => v.item.id === request.view.item.id)?.state.remainingAmount
          const changed = price !== undefined && rest !== undefined && rest > 0 && rest !== state?.remainingAmount
          fb = feedback(coveredMessage(title, changed ? { amount: rest, currency: price.currency } : undefined), {}, changed)
          fb.finish([await session.coverTheRest(request.view.item.id, fb.local)])
          break
        }
        case 'edit': {
          if (request.row.kind === 'full') {
            const q = Number(qty)
            if (!Number.isSafeInteger(q) || q < 1 || q > maxQty) {
              setError(`Choose a number from 1 to ${maxQty}.`)
              break
            }
            fb = feedback('Updated.')
            fb.finish([await session.updateClaim(request.row.claimId, { quantity: q }, fb.local)])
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
            fb = feedback(`Updated to ${moneyText(m)}.`)
            fb.finish([await session.updateClaim(request.row.claimId, { amount: m.amount }, fb.local)])
          }
          break
        }
        case 'withdraw': {
          fb = feedback(takenBack(request.what), { offline: takenBack(request.what, true) })
          fb.finish([await session.withdraw(request.claimId, fb.local)])
          break
        }
        case 'nickname': {
          const n = nickname.trim()
          const f = (fb = feedback(n ? `Friends now see you as ${n}.` : 'Friends now see you as Someone.', {
            afterError: 'Your earlier gifts still show your old name. Please try again.',
          }))
          f.finish(await session.setNickname(n || undefined, { applyToExisting: applyExisting, onSaved: f.saved }))
          break
        }
      }
    } catch (err) {
      if (fb?.failed(err)) return
      if (view && isHippoError(err, 'item-unavailable') && (request.mode === 'claim' || request.mode === 'pledge' || request.mode === 'cover')) {
        // Someone else got there first, or the wish left the list. The form cannot help any more:
        // close it, so the card behind shows what is true now, and say what changed.
        const now = session.getSnapshot().items.find((v) => v.item.id === view.item.id)
        onDone(true)
        notify(unavailableMessage(view.item.title, request.mode, now))
        return
      }
      // Nothing was said yet, so the problem is shown in the form.
      setError(actionErrorMessage(err))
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
  /** Says "Sent." once gifts reported as not sent have gone out; it outlives the sheet. */
  sent: SentWatch
  /** `succeeded` is true when the action was saved or the wish is no longer open (the caller moves focus to the wish's card). */
  onClose: (succeeded: boolean) => void
}

export function ClaimSheet({ request, session, sent, onClose }: ClaimSheetProps) {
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
      {shown ? <Body key={track.n} request={shown} session={session} sent={sent} onDone={onClose} /> : null}
    </BottomSheet>
  )
}
