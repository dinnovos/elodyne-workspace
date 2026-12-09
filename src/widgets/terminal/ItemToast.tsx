// The notice under a list of saved items: what just happened, with "Deshacer" when it can be undone.

import type { Toast } from "./useItemActions";

export function ItemToast({ toast, dismiss, className = "" }: { toast: Toast; dismiss: () => void; className?: string }) {
  return (
    <div className={`sc-toast${toast.error ? " sc-toast-error" : ""} ${className}`.trim()} role={toast.error ? "alert" : "status"}>
      <span>{toast.text}</span>
      {toast.undo && <button type="button" onClick={toast.undo}>Deshacer</button>}
      <button type="button" className="sc-toast-close" aria-label="Cerrar aviso" onClick={dismiss}>×</button>
    </div>
  );
}
