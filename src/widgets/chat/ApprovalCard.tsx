import { useState } from "react";
import type { ApprovalRequest } from "./types";

const RISK_LABELS = ["bajo", "bajo", "medio", "alto", "crítico", "extremo"] as const;

interface Props {
  request: ApprovalRequest;
  onApprove: () => void;
  onReject: (reason?: string) => void;
}

export function ApprovalCard({ request, onApprove, onReject }: Props) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  const riskLevel = Math.min(request.risk_level, 5);

  let argsDisplay = "";
  try {
    argsDisplay = JSON.stringify(JSON.parse(request.args_json), null, 2);
  } catch {
    argsDisplay = request.args_json;
  }

  function handleRejectConfirm() {
    onReject(reason.trim() || undefined);
  }

  function handleCancelReject() {
    setRejecting(false);
    setReason("");
  }

  return (
    <div className="chat-approval">
      <div className="chat-approval-header">
        <span className="chat-approval-title">Aprobación requerida</span>
        {riskLevel >= 2 && (
          <span className={`chat-approval-risk chat-approval-risk--${riskLevel}`}>
            riesgo {RISK_LABELS[riskLevel]}
          </span>
        )}
      </div>

      <div className="chat-approval-body">
        <span className="chat-approval-tool">{request.tool_name}</span>
        {argsDisplay && (
          <pre className="chat-approval-args">{argsDisplay}</pre>
        )}
      </div>

      {rejecting ? (
        <div className="chat-approval-reject-form">
          <input
            className="chat-approval-reason-input"
            placeholder="Razón del rechazo (opcional)"
            value={reason}
            onChange={e => setReason(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") handleRejectConfirm(); if (e.key === "Escape") handleCancelReject(); }}
            autoFocus
          />
          <div className="chat-approval-actions">
            <button className="chat-approval-btn chat-approval-btn--reject" onClick={handleRejectConfirm}>
              Confirmar rechazo
            </button>
            <button className="chat-approval-btn chat-approval-btn--cancel" onClick={handleCancelReject}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="chat-approval-actions">
          <button className="chat-approval-btn chat-approval-btn--approve" onClick={onApprove}>
            ✓ Aprobar
          </button>
          <button className="chat-approval-btn chat-approval-btn--reject" onClick={() => setRejecting(true)}>
            ✗ Rechazar
          </button>
        </div>
      )}
    </div>
  );
}
