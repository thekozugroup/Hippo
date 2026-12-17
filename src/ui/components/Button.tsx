import { useState, type ComponentPropsWithRef, type FocusEvent, type MouseEvent, type ReactNode } from 'react'
import { cx } from '../cx.ts'
import './Button.css'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'frost' | 'danger'

interface ButtonCommon {
  /** Visual style. */
  variant?: ButtonVariant
  /** `lg` is 56px tall with an uppercase label; `md` is 48px. */
  size?: 'lg' | 'md'
  /** Optional leading icon (decorative). */
  icon?: ReactNode
  /** Shows a spinner, sets `aria-busy` and ignores clicks without losing focus. */
  loading?: boolean
  /** Stretch to the container width. */
  fullWidth?: boolean
  children: ReactNode
}

export interface ButtonProps
  extends ButtonCommon,
    Omit<ComponentPropsWithRef<'button'>, 'children'> {}

export interface LinkButtonProps
  extends ButtonCommon,
    Omit<ComponentPropsWithRef<'a'>, 'children'> {
  /** Destination. */
  href: string
}

function classes({ variant = 'secondary', size = 'lg', loading, fullWidth }: ButtonCommon, className?: string) {
  return cx(
    'btn',
    `btn--${variant}`,
    `btn--${size}`,
    variant === 'frost' && 'frost frost--on-hero',
    loading && 'is-loading',
    fullWidth && 'btn--full',
    className,
  )
}

function Inner({ icon, loading, children }: Pick<ButtonCommon, 'icon' | 'loading' | 'children'>) {
  return (
    <>
      {icon ? (
        // The spinner takes the icon's place: nothing shifts, the icon turns into it.
        <span className="btn__icon" aria-hidden="true">
          {icon}
          {loading ? <span className="btn__spinner" /> : null}
        </span>
      ) : loading ? (
        <span className="btn__spinner" aria-hidden="true" />
      ) : null}
      <span className="btn__label">{children}</span>
    </>
  )
}

/**
 * Pill button. Loading keeps focus and ignores clicks. `disabled` uses the native attribute,
 * except on a button that has focus when it is disabled (a "Save" that has just saved): the
 * native attribute would drop focus to the page, so that button stays where focus is, says it is
 * disabled (`aria-disabled`) and ignores presses, until focus leaves it.
 */
export function Button({
  variant,
  size,
  icon,
  loading,
  fullWidth,
  children,
  className,
  onClick,
  onFocus,
  onBlur,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  const [focused, setFocused] = useState(false)
  const held = disabled === true && focused
  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (loading || held) {
      e.preventDefault()
      return
    }
    onClick?.(e)
  }
  const handleFocus = (e: FocusEvent<HTMLButtonElement>) => {
    setFocused(true)
    onFocus?.(e)
  }
  const handleBlur = (e: FocusEvent<HTMLButtonElement>) => {
    setFocused(false)
    onBlur?.(e)
  }
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled && !held}
      className={classes({ variant, size, loading, fullWidth, children }, className)}
      aria-busy={loading || undefined}
      aria-disabled={loading || held || undefined}
      onClick={handleClick}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <Inner icon={icon} loading={loading}>
        {children}
      </Inner>
    </button>
  )
}

/** A link styled as a `Button`; `loading` behaves as it does on `Button`. */
export function LinkButton({ variant, size, icon, loading, fullWidth, children, className, onClick, ...rest }: LinkButtonProps) {
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    // Like Button: loading ignores activation but keeps the link focusable.
    if (loading) {
      e.preventDefault()
      return
    }
    onClick?.(e)
  }
  return (
    <a
      {...rest}
      className={classes({ variant, size, loading, fullWidth, children }, className)}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={handleClick}
    >
      <Inner icon={icon} loading={loading}>
        {children}
      </Inner>
    </a>
  )
}
