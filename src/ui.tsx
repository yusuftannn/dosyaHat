import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type FormEvent,
} from "react";
import type { Demo } from "./demo";

type Context = {
  data: Demo;
  update: (operation: (demo: Demo) => Demo) => boolean;
  access: Record<string, number>;
  verify: (key: string) => void;
  resetAccess: () => void;
};
export const DemoContext = createContext<Context | null>(null);
export function useDemo() {
  const context = useContext(DemoContext);
  if (!context) throw Error("Demo verisi bulunamadı.");
  return context;
}
export function Badge({ children }: { children: string }) {
  const tone = ["Aktif", "Kabul edildi", "Tamamlandı", "Yayımlandı"].includes(
    children,
  )
    || ["Geçerli", "SMTP’ye iletildi"].includes(children)
    ? "green"
    : ["İptal edildi", "Gönderilemedi", "Paylaşım kapalı", "Gönderim iptal edildi", "Gecikti"].includes(children)
      ? "red"
    : ["Revizyon istendi", "Bekliyor", "Sırada", "Süresi doldu", "İncelemede", "İnceleme bekliyor"].includes(children)
      ? "amber"
      : children === "Açık"
        ? "blue"
        : "neutral";
  return <span className={"badge " + tone}>{children}</span>;
}
export function Sidebar({ brand, label, children, footer }: {
  brand: ReactNode; label: string; children: ReactNode; footer?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <aside className="sidebar" data-expanded={expanded} onKeyDown={(event) => {
      if (event.key === "Escape" && expanded) {
        setExpanded(false);
        toggle.current?.focus();
      }
    }}>
      <div className="sidebar-top">
        {brand}
        <button ref={toggle} type="button" className="menu-toggle" aria-expanded={expanded}
          aria-controls="app-navigation" onClick={() => setExpanded(!expanded)}>
          <span aria-hidden="true">{expanded ? "×" : "☰"}</span> Menü
        </button>
      </div>
      <nav id="app-navigation" aria-label={label} onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("a")) setExpanded(false);
      }}>
        {children}
      </nav>
      {footer}
    </aside>
  );
}

export function StatusPanel({ children, loading = false }: { children: ReactNode; loading?: boolean }) {
  return <div className="status-panel" role={loading ? "status" : undefined}>
    {loading && <span className="status-spinner" aria-hidden="true" />}
    {children}
  </div>;
}

export function useFieldErrors(prefix: string) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  function field(name: string) {
    return {
      name,
      "aria-invalid": !!errors[name],
      "aria-describedby": errors[name] ? prefix + "-" + name : undefined,
      onInput: () => {
        if (errors[name]) setErrors((existing) => ({ ...existing, [name]: "" }));
      },
    };
  }
  function invalid(event: FormEvent<HTMLFormElement>) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement) || !input.name) return;
    event.preventDefault();
    const value = input.dataset.invalid || input.validationMessage;
    setErrors((existing) => ({ ...existing, [input.name]: value }));
    if (input.form?.querySelector(":invalid:not(fieldset)") === input) input.focus();
  }
  function error(name: string) {
    return errors[name] ? <small id={prefix + "-" + name} className="field-error" role="alert">{errors[name]}</small> : null;
  }
  return { field, invalid, error, clear: () => setErrors({}),
    set: (name: string, value: string) => setErrors((existing) => ({ ...existing, [name]: value })) };
}
export const ErrorText = ({ value }: { value: string }) =>
  value ? (
    <p className="error" role="alert">
      {value}
    </p>
  ) : null;
export const message = (error: unknown) =>
  error instanceof Error ? error.message : "İşlem tamamlanamadı.";
export function Heading({
  title,
  children,
  context,
}: {
  title: string;
  children?: ReactNode;
  context?: string;
}) {
  return (
    <header className="heading">
      <div>
        {context && <p className="eyebrow">{context}</p>}
        <h1>{title}</h1>
      </div>
      {children}
    </header>
  );
}
export function Dialog({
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
    const dialog = ref.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="dialog-head">
        <h2 id="dialog-title">{title}</h2>
        <button type="button" aria-label="Kapat" onClick={close}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function date(value: string) {
  return new Intl.DateTimeFormat("tr-TR", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(value));
}
