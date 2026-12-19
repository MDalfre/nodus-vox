// Short messages in a corner that do not push the layout: confirmations and errors.

import { createContext, useCallback, useContext, useRef, useState } from "react";
import { Close } from "./icons";

export type Toast = {
  id: number;
  text: string;
  /** Where it came from, shown first: "Voice", "Screen", "Network". */
  source?: string;
  tone: "info" | "error";
  /** Stays until closed. */
  sticky?: boolean;
};

export type NewToast = Omit<Toast, "id">;

/** How long a toast stays, unless sticky. */
const LIFETIME = { info: 2500, error: 8000 };
/** Older toasts go once there are more than this. */
const MAX = 4;

/** The list and what changes it, kept by the App. */
export function useToastList() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);

  const dismiss = useCallback(
    (id: number) => setToasts((all) => all.filter((toast) => toast.id !== id)),
    [],
  );

  const push = useCallback(
    (toast: NewToast) => {
      const id = next.current++;
      setToasts((all) => [
        // The same text again replaces the old one instead of piling up.
        ...all.filter((t) => t.text !== toast.text || t.source !== toast.source).slice(-(MAX - 1)),
        { ...toast, id },
      ]);
      if (!toast.sticky) setTimeout(() => dismiss(id), LIFETIME[toast.tone]);
    },
    [dismiss],
  );

  return { toasts, push, dismiss };
}

/**
 * Lets any component show a toast without passing the function down through every level. Like a
 * singleton injected by a DI container (Dagger, Spring) in Kotlin/Java.
 */
export const ToastContext = createContext<(toast: NewToast) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}) {
  return (
    <ol className="toasts" aria-live="polite">
      {toasts.map((toast) => (
        <li
          key={toast.id}
          className={`toast ${toast.tone}`}
          role={toast.tone === "error" ? "alert" : "status"}
        >
          <p>
            {toast.source && <b>{toast.source}: </b>}
            {toast.text}
          </p>
          <button
            className="quiet icon-button"
            aria-label="Close"
            onClick={() => onDismiss(toast.id)}
          >
            <Close />
          </button>
        </li>
      ))}
    </ol>
  );
}
