import { useEffect, useState } from "react";
import { subscribeConfirm, resolveConfirm } from "../hooks/useConfirm";
import type { ConfirmOptions } from "../hooks/useConfirm";
import "./ConfirmDialog.css";

export function ConfirmDialog() {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);

  useEffect(() => subscribeConfirm(setOpts), []);

  if (!opts) return null;

  const confirm = () => resolveConfirm(true);
  const cancel  = () => resolveConfirm(false);

  return (
    <div className="cdlg-backdrop" onMouseDown={cancel}>
      <div className="cdlg-panel" onMouseDown={e => e.stopPropagation()}>
        {opts.title && <p className="cdlg-title">{opts.title}</p>}
        <p className="cdlg-message">{opts.message}</p>
        <div className="cdlg-actions">
          <button className="cdlg-btn cdlg-btn--cancel" onClick={cancel}>
            {opts.cancelLabel ?? "Cancelar"}
          </button>
          <button
            className={`cdlg-btn cdlg-btn--confirm${opts.danger ? " cdlg-btn--danger" : ""}`}
            onClick={confirm}
            autoFocus
          >
            {opts.confirmLabel ?? "Confirmar"}
          </button>
        </div>
      </div>
    </div>
  );
}
