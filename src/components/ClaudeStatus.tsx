import { useState, useEffect, useRef } from "react";
import { apiGet, apiPost } from "../lib/api/client";
import "./ClaudeStatus.css";

interface ClaudeStatusData {
  mcp_registered:  boolean;
  skill_installed: boolean;
  hook_installed:  boolean;
  connected:       boolean;
  mcp_url:         string;
}

const POLL_INTERVAL_MS = 15_000;

export function ClaudeStatusBadge() {
  const [status,      setStatus]      = useState<ClaudeStatusData | null>(null);
  const [open,        setOpen]        = useState(false);
  const [connecting,  setConnecting]  = useState(false);
  const [showManual,  setShowManual]  = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const fetchStatus = async () => {
    try {
      const data = await apiGet<ClaudeStatusData>("/api/v1/claude/status");
      setStatus(data);
    } catch { /* server may not be ready yet */ }
  };

  useEffect(() => {
    void fetchStatus();
    const id = setInterval(() => void fetchStatus(), POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
        setShowManual(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const handleConnect = async () => {
    setConnecting(true);
    try {
      await apiPost("/api/v1/claude/connect", {});
      await fetchStatus();
      setOpen(false);
      setShowManual(false);
    } finally {
      setConnecting(false);
    }
  };

  if (!status) return null;

  if (status.connected) {
    return (
      <div className="claude-badge claude-badge--connected" title="Claude Code conectado con Elodyne">
        <span className="claude-badge-dot" />
        <span className="claude-badge-label">Claude</span>
      </div>
    );
  }

  return (
    <div className="claude-badge-wrapper" ref={wrapperRef}>
      <button
        className="claude-badge claude-badge--disconnected"
        title="Claude Code no conectado — click para conectar"
        onClick={() => setOpen(o => !o)}
      >
        <span className="claude-badge-dot" />
        <span className="claude-badge-label">Claude</span>
      </button>

      {open && (
        <div className="claude-popover">
          <p className="claude-popover-title">Conectar Claude Code</p>
          <p className="claude-popover-desc">
            Elodyne puede registrarse automáticamente en Claude Code para que sus herramientas
            estén disponibles en cualquier proyecto.
          </p>

          <div className="claude-popover-checks">
            <div className={`claude-popover-check${status.mcp_registered ? " ok" : ""}`}>
              <span>{status.mcp_registered ? "✓" : "○"}</span>
              MCP global registrado
            </div>
            <div className={`claude-popover-check${status.hook_installed ? " ok" : ""}`}>
              <span>{status.hook_installed ? "✓" : "○"}</span>
              Resumen del proyecto al iniciar Claude
            </div>
            <div className={`claude-popover-check${status.skill_installed ? " ok" : ""}`}>
              <span>{status.skill_installed ? "✓" : "○"}</span>
              Skills de Elodyne instaladas
            </div>
          </div>

          <button
            className="claude-popover-connect-btn"
            onClick={() => void handleConnect()}
            disabled={connecting}
          >
            {connecting ? "Conectando…" : "Conectar automáticamente"}
          </button>

          <button
            className="claude-popover-manual-toggle"
            onClick={() => setShowManual(v => !v)}
          >
            {showManual ? "▲" : "▼"} Conectar manualmente
          </button>

          {showManual && (
            <div className="claude-popover-manual">
              <p>Ejecuta en la terminal:</p>
              <pre>{`claude mcp add --scope user --transport http elodyne \\\n  ${status.mcp_url}`}</pre>
              <p>El skill <code>/elodyne</code> se instala automáticamente la próxima vez que Elodyne arranque tras conectar.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
