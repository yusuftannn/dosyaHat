import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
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
    ? "green"
    : ["Revizyon istendi", "Gecikti", "Paylaşım kapalı"].includes(children)
      ? "amber"
      : ["İncelemede", "Açık"].includes(children)
        ? "blue"
        : "neutral";
  return <span className={"badge " + tone}>{children}</span>;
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
