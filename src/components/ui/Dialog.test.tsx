// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'

describe('Dialog', () => {
  it('renders nothing when closed and opens modally when open', () => {
    const { rerender } = render(
      <Dialog open={false} title="Test" onClose={vi.fn()}>
        <p>body</p>
      </Dialog>,
    )
    expect(screen.queryByText('body')).toBeNull()
    rerender(
      <Dialog open title="Test" onClose={vi.fn()}>
        <p>body</p>
      </Dialog>,
    )
    expect(screen.getByText('body')).toBeTruthy()
    expect((document.querySelector('dialog') as HTMLDialogElement).open).toBe(true)
  })

  it('calls onClose on backdrop click but not on content click', () => {
    const onClose = vi.fn()
    render(
      <Dialog open title="Test" onClose={onClose}>
        <p>body</p>
      </Dialog>,
    )
    fireEvent.click(screen.getByText('body'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('dialog')!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('calls onClose when the native close event fires (Escape)', () => {
    const onClose = vi.fn()
    render(
      <Dialog open title="Test" onClose={onClose}>
        <p>body</p>
      </Dialog>,
    )
    fireEvent(document.querySelector('dialog')!, new Event('close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('gives focus back to the control that opened it', () => {
    const page = (open: boolean) => (
      <>
        <button>open</button>
        <Dialog open={open} title="Test" onClose={vi.fn()}>
          <button>inside</button>
        </Dialog>
      </>
    )
    const { rerender } = render(page(false))
    screen.getByText('open').focus()
    rerender(page(true))
    screen.getByText('inside').focus()
    rerender(page(false))
    expect(document.activeElement).toBe(screen.getByText('open'))
  })

  it('stays open on a click in its padding, or when a text selection ends outside', () => {
    const onClose = vi.fn()
    render(
      <Dialog open title="Test" onClose={onClose}>
        <input aria-label="name" />
      </Dialog>,
    )
    const dialog = document.querySelector('dialog')!
    dialog.getBoundingClientRect = () => ({ left: 100, top: 100, right: 300, bottom: 300 }) as DOMRect
    fireEvent.mouseDown(dialog, { clientX: 105, clientY: 105 })
    fireEvent.click(dialog, { clientX: 105, clientY: 105 })
    fireEvent.mouseDown(screen.getByLabelText('name'), { clientX: 200, clientY: 200 })
    fireEvent.click(dialog, { clientX: 20, clientY: 200 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(dialog, { clientX: 20, clientY: 200 })
    fireEvent.click(dialog, { clientX: 20, clientY: 200 })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
