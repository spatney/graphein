import { useEffect, useRef, type ReactNode } from 'react';

interface DialogProps {
  open: boolean;
  label: string;
  onClose(): void;
  className?: string;
  children: ReactNode;
}

/** A native modal dialog: the browser keeps focus inside, closes on Escape and returns focus after. */
export function Dialog({ open, label, onClose, className = '', children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      // The event comes a moment later, when the dialog may be open again.
      onClose={() => open && !ref.current?.open && onClose()}
      // The dialog fills its own box, so a click that lands on the element itself is on the backdrop.
      onClick={(event) => event.target === ref.current && onClose()}
      className={`bg-paper text-ink backdrop:bg-black/40 ${className}`}
    >
      {open && children}
    </dialog>
  );
}
