import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Ellipsis, X } from 'lucide-react';
import type { Book } from '../shared/types';

export async function api<T>(url: string, method = 'GET', input?: unknown): Promise<T> {
  const form = input instanceof FormData;
  const response = await fetch(`/api/${url}`, {
    method,
    headers: form || !input ? {} : { 'Content-Type': 'application/json' },
    body: form ? input : JSON.stringify(input),
  });
  if (response.status === 401 && url !== 'login') location.reload();
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}
export function message(e: unknown) {
  return e instanceof Error ? e.message : 'Please try again.';
}
export function Logo() {
  return (
    <div className="logo">
      <img src="/art/mark.svg" alt="" />
      Marginalia
    </div>
  );
}
export function Cover({ book }: { book: Book }) {
  return (
    <div className="cover">
      {book.cover ? <img src={book.cover} alt="" /> : <span>{book.title}</span>}
    </div>
  );
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    d.querySelector<HTMLElement>('[data-focus]')?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
      aria-label={title}
    >
      <section>
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  );
}
export function Options({
  label,
  children,
  trigger,
}: {
  label: string;
  children: ReactNode;
  trigger?: ReactNode;
}) {
  const [open, set] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!ref.current?.contains(e.target as Node)) set(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') set(false);
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div ref={ref} className="options">
      <button
        className="icon"
        title={label}
        aria-label={label}
        aria-expanded={open}
        onClick={() => set(!open)}
      >
        {trigger || <Ellipsis />}
      </button>
      {open && (
        <div className="menu" onClick={() => set(false)}>
          {children}
        </div>
      )}
    </div>
  );
}
export function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy">
      <code>{text}</code>
      <button
        className="icon"
        title="Copy"
        onClick={async () => {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  );
}
export function Confirm({
  title,
  children,
  action,
  close,
}: {
  title: string;
  children: ReactNode;
  action: () => Promise<void>;
  close: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} close={close}>
      <p>{children}</p>
      {error && <p className="error">{error}</p>}
      <footer>
        <button className="secondary" onClick={close}>
          Cancel
        </button>
        <button
          className="danger-button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await action();
              close();
            } catch (e) {
              setError(message(e));
              setBusy(false);
            }
          }}
        >
          {title}
        </button>
      </footer>
    </Modal>
  );
}
