import { motionOff } from '../../ui/motion.ts'

/**
 * The first field of a form (`within`, a selector) with something to fix takes focus, and is
 * brought into the window together with the words under it that say what is wrong. Focus alone
 * brings in the field's own box: on a short window that leaves a red field at an edge of the
 * window, with its label above the edge or its reason below it. So the page is moved by the
 * field's whole part (label, control and error), to the middle of the window, unless all of it
 * shows already (above a toast, where one is showing).
 */
export function focusFirstError(within: string): void {
  window.requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`${within} [aria-invalid="true"], ${within} .field__error`)
    if (!el) return
    el.focus({ preventScroll: true })
    const part = el.closest<HTMLElement>('.field') ?? el
    const box = part.getBoundingClientRect()
    const toast = document.querySelector('.toast-region:not(.toast-region--inline)')?.getBoundingClientRect()
    const floor = toast !== undefined && toast.height > 0 ? toast.top : window.innerHeight
    if (box.top >= 0 && box.bottom <= floor) return
    part.scrollIntoView?.({ block: 'center', behavior: motionOff() ? 'instant' : 'smooth' })
  })
}
