'use client'

import * as React from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { cn } from '@/lib/utils'

interface ModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  children: React.ReactNode
  footer?: React.ReactNode
  /** Where focus goes when the dialog closes; by default it returns to whatever had it before the dialog opened. */
  finalFocus?: React.RefObject<HTMLElement | null>
}

export function Modal({ open, onOpenChange, title, description, children, footer, finalFocus }: ModalProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 bg-black/40 dark:bg-black/60 z-40" />
        <Dialog.Popup
          finalFocus={finalFocus}
          className={cn(
            'fixed z-50 bg-popover shadow-lg flex flex-col overflow-hidden',
            // Below md: edge-to-edge full-height sheet sized in dvh so the footer clears the on-screen keyboard.
            'inset-0 h-dvh max-h-dvh w-full pt-safe pl-safe pr-safe',
            // md and up: the centered dialog.
            'md:inset-auto md:left-1/2 md:top-1/2 md:-translate-x-1/2 md:-translate-y-1/2',
            'md:h-auto md:max-h-[90vh] md:max-w-md md:mx-4 md:p-0 md:rounded-lg md:border md:border-border',
          )}
        >
          <div className="px-4 pt-4 md:px-6 md:pt-6 shrink-0">
            <Dialog.Title className="text-lg font-semibold text-foreground [overflow-wrap:anywhere]">{title}</Dialog.Title>
            {description && (
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                {description}
              </Dialog.Description>
            )}
          </div>
          <div className="px-4 md:px-6 mt-4 pb-6 flex-1 overflow-y-auto overscroll-contain min-h-0">
            {children}
          </div>
          {footer && (
            <div className="shrink-0 border-t border-border px-4 md:px-6 py-4">
              <div className="pb-safe md:pb-0">{footer}</div>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
