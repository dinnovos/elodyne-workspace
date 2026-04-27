import { useEffect, useRef } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useVoice } from "../../voice/VoiceContext";
import "./VoiceWidget.css";

const SESSION_ID = "voice-widget-session";
const USER_ID    = "desktop-user";

export function VoiceWidget({ id }: WidgetProps) {
  const voice = useVoice();
  const transcriptRef = useRef<HTMLDivElement>(null);

  useWidgetReport(id, {
    session_state:    voice.sessionState,
    is_listening:     voice.isListening,
    is_speaking:      voice.isSpeaking,
    wake_word_active: voice.wakeWordListening,
    wake_word_phrase: voice.wakeWordPhrase,
    error:            voice.error ?? null,
  });

  // Auto-scroll transcript
  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [voice.transcript]);

  const isActive = voice.sessionState === "active" || voice.sessionState === "connecting";

  const wakeIndicatorState: "dormant" | "listening" | "active" =
    isActive ? "active"
    : voice.wakeWordListening ? "listening"
    : "dormant";

  function handleToggle() {
    if (isActive) {
      voice.stopSession();
    } else {
      void voice.startSession(SESSION_ID, USER_ID, "manual");
    }
  }

  const transcriptLines = voice.transcript
    ? voice.transcript.split("\n").slice(-6)
    : [];

  return (
    <div className="voice-root">
      {/* Header */}
      <div className="voice-header">
        <span className="voice-title">Voz</span>
        <WakeWordIndicator state={wakeIndicatorState} />
      </div>

      {/* Status bar */}
      <div className="voice-status-bar">
        {!voice.serverVoiceEnabled && (
          <span className="voice-status-notice">Voz no disponible en el servidor</span>
        )}
        {voice.serverVoiceEnabled && voice.sessionState === "idle" && (
          <span className="voice-status-idle">
            {voice.wakeWordPhrase && voice.wakeWordSupported
              ? `Di "${voice.wakeWordPhrase}" para activar`
              : "Presiona el micrófono para hablar"}
          </span>
        )}
        {voice.isSpeaking && (
          <span className="voice-status-speaking">El agente está hablando…</span>
        )}
        {voice.isListening && !voice.isSpeaking && (
          <span className="voice-status-listening">Escuchando…</span>
        )}
        {voice.sessionState === "connecting" && (
          <span className="voice-status-connecting">Conectando…</span>
        )}
      </div>

      {/* Mic button */}
      <div className="voice-controls">
        <button
          className={`voice-mic-btn ${isActive ? "voice-mic-btn--active" : ""} ${voice.sessionState === "connecting" ? "voice-mic-btn--connecting" : ""}`}
          onClick={handleToggle}
          disabled={
            voice.sessionState === "connecting" ||
            voice.sessionState === "closing" ||
            !voice.serverVoiceEnabled
          }
          title={isActive ? "Detener sesión" : "Iniciar sesión de voz"}
        >
          {voice.sessionState === "connecting" ? (
            <svg className="voice-spinner" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
                strokeDasharray="31.4 31.4" strokeLinecap="round" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="currentColor" width="26" height="26">
              <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.93V21h2v-3.07A7 7 0 0 0 19 11h-2z"/>
            </svg>
          )}
        </button>

        {/* Speaking waveform rings */}
        {voice.isSpeaking && (
          <div className="voice-rings" aria-hidden>
            <span className="voice-ring voice-ring--1" />
            <span className="voice-ring voice-ring--2" />
            <span className="voice-ring voice-ring--3" />
          </div>
        )}
      </div>

      {/* Error */}
      {voice.sessionState === "error" && voice.error && (
        <div className="voice-error">
          <span className="voice-error-text">{voice.error}</span>
          <button
            className="voice-retry-btn"
            onClick={() => void voice.startSession(SESSION_ID, USER_ID, "manual")}
          >
            Reintentar
          </button>
        </div>
      )}

      {/* Transcript */}
      <div className="voice-transcript-wrap">
        <div ref={transcriptRef} className="voice-transcript">
          {transcriptLines.length > 0 ? (
            transcriptLines.map((line, i) => (
              <p key={i} className={`voice-transcript-line ${line.startsWith("◀") ? "voice-transcript-line--agent" : ""}`}>
                {line}
              </p>
            ))
          ) : voice.sessionState === "active" ? (
            <p className="voice-transcript-empty">La transcripción aparecerá aquí…</p>
          ) : null}
        </div>
      </div>

      {/* Wake word notice */}
      {voice.wakeWordPhrase && !voice.wakeWordSupported && (
        <div className="voice-wake-notice">
          Wake word no disponible en este navegador
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// WakeWordIndicator
// ---------------------------------------------------------------------------

function WakeWordIndicator({ state }: { state: "dormant" | "listening" | "active" }) {
  const label = state === "active" ? "Sesión activa"
    : state === "listening" ? "Escuchando wake word…"
    : "Wake word inactivo";

  return (
    <div className={`voice-wake-indicator voice-wake-indicator--${state}`} title={label}>
      <span className="voice-wake-dot" />
    </div>
  );
}
