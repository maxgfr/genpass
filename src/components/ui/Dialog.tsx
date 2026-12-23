import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'

interface DialogProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
}

/** Modal on the native <dialog> element: focus trap, Escape, and backdrop
 *  dismissal come from the platform. */
export function Dialog({ open, title, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)

  const pressedInside = useRef(false)

  useEffect(() => {
    const dialog = ref.current
    if (!open || !dialog) return
    const opener = document.activeElement
    if (!dialog.open) dialog.showModal()
    return () => {
      // Closing removes the element, so the browser does not give focus back.
      if (document.activeElement === document.body && opener instanceof HTMLElement) opener.focus()
    }
  }, [open])

  /** The dialog's own padding is the same event target as its backdrop. */
  const inside = (e: MouseEvent) => {
    const box = ref.current!.getBoundingClientRect()
    return e.clientX > box.left && e.clientX < box.right && e.clientY > box.top && e.clientY < box.bottom
  }

  if (!open) return null

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-label={title}
      onClose={onClose}
      onMouseDown={(e) => {
        pressedInside.current = inside(e)
      }}
      onClick={(e) => {
        // Click on the backdrop: not on the content or the padding, nor the end
        // of a text selection that started in a field.
        if (e.target === ref.current && !inside(e) && !pressedInside.current) onClose()
      }}
    >
      <h2 className="dialog__title">{title}</h2>
      {children}
    </dialog>
  )
}
