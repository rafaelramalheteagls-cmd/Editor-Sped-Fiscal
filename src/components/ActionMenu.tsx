import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export function ActionMenu({ label, primary = false, children }: {
  label: string;
  primary?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = content.current;
    if (!open || !menu) return;
    const fitViewport = () => {
      menu.style.removeProperty('translate');
      const { left, right } = menu.getBoundingClientRect();
      const viewport = document.documentElement.clientWidth;
      const offset = left < 8 ? 8 - left : Math.min(0, viewport - 8 - right);
      menu.style.translate = offset + 'px';
    };
    fitViewport();
    window.addEventListener('resize', fitViewport);
    return () => window.removeEventListener('resize', fitViewport);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open]);

  return (
    <div
      className="fiscal-menu"
      ref={container}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button type="button" ref={trigger} className={primary ? 'fiscal-button fiscal-primary' : 'fiscal-button'}
        aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {label}<ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && <div ref={content} className="fiscal-menu-content">{children(() => {
        setOpen(false);
        trigger.current?.focus();
      })}</div>}
    </div>
  );
}
