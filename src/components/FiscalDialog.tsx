import { useEffect, useRef, type ReactNode } from 'react';

export function FiscalDialog({ label, onClose, children }: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={ref} className="fiscal-dialog" aria-label={label}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      {children}
    </dialog>
  );
}
