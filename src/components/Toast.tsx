import { useEffect, useState } from "react";
import { subscribeToast } from "../hooks/toastStore";
import "./Toast.css";

interface ToastItem {
  id:      number;
  message: string;
}

let nextId = 0;
/** Long messages need longer to read: a base time plus a little per character, capped. */
function toastDurationMs(message: string): number {
  return Math.min(15_000, 4_000 + message.length * 45);
}

export function ToastContainer() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    return subscribeToast(message => {
      const id = ++nextId;
      setToasts(prev => [...prev, { id, message }]);
      setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== id));
      }, toastDurationMs(message));
    });
  }, []);

  if (toasts.length === 0) return null;

  function dismiss(id: number) {
    setToasts(prev => prev.filter(t => t.id !== id));
  }

  return (
    <div className="toast-container">
      {toasts.map(t => (
        <div key={t.id} className="toast" onClick={() => dismiss(t.id)}>
          <span className="toast-text">{t.message}</span>
          <button className="toast-close" aria-label="Cerrar">
            <svg viewBox="0 0 12 12" fill="currentColor" width="10" height="10">
              <path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="1.8"
                strokeLinecap="round" fill="none"/>
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}
