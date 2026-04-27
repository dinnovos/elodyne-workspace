import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useChat } from "./useChat";
import { useApprovals } from "./useApprovals";
import { ApprovalCard } from "./ApprovalCard";
import { MessageBubble } from "./MessageBubble";
import { useStt, type SttState } from "../../hooks/useStt";
import "./ChatWidget.css";

// ---------------------------------------------------------------------------
// SttButton — WhatsApp-style press-and-hold
// ---------------------------------------------------------------------------

function SttButton({ sttState, onStart, onStop }: {
  sttState: SttState;
  onStart: () => void;
  onStop: () => void;
}) {
  const isRecording    = sttState === "recording";
  const isTranscribing = sttState === "transcribing";
  const isError        = sttState === "error";

  const title = isRecording ? "Suelta para transcribir"
    : isTranscribing ? "Transcribiendo…"
    : isError ? "Error de micrófono"
    : "Mantén presionado para grabar";

  return (
    <button
      className={`chat-stt-btn chat-stt-btn--${sttState}`}
      title={title}
      onMouseDown={onStart}
      onMouseUp={onStop}
      onMouseLeave={() => { if (isRecording) onStop(); }}
      onTouchStart={e => { e.preventDefault(); onStart(); }}
      onTouchEnd={e => { e.preventDefault(); onStop(); }}
      disabled={isTranscribing}
    >
      {isTranscribing ? (
        <span className="chat-stt-spinner" />
      ) : (
        <svg viewBox="0 0 20 20" fill="currentColor" width="14" height="14">
          <path d="M10 12a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v4a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H3a7 7 0 0 0 6 6.93V18h2v-2.07A7 7 0 0 0 17 9h-2z"/>
        </svg>
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// ChatWidget
// ---------------------------------------------------------------------------

export function ChatWidget({ id, config }: WidgetProps) {
  const sessionId = config.sessionId as string;
  const userId    = config.userId as string | undefined;

  const { state, sendMessage, loadHistory, abort, makeInputHandlers } = useChat(sessionId, userId);

  useWidgetReport(id, {
    session_id:    sessionId ?? null,
    user_id:       userId ?? "default",
    message_count: state.messages.length,
    is_streaming:  state.streaming,
    active_tool:   state.activeTool?.tool ?? null,
  });
  const { pending: pendingApprovals, approve, reject } = useApprovals();
  const [input, setInput] = useState("");
  const bottomRef   = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { handleSend, handleKeyDown, handleInput } = makeInputHandlers(input, setInput, textareaRef);

  const { sttState, startRecording, stopRecording } = useStt(text => {
    setInput(prev => prev ? `${prev} ${text}` : text);
    textareaRef.current?.focus();
  });

  useEffect(() => { loadHistory(); }, [loadHistory]);

  // Bridge: receive injected messages from EDP chat.inject
  useEffect(() => {
    function handler(e: Event) {
      const { message, session_id: target } = (e as CustomEvent<{ message: string; session_id?: string }>).detail;
      if (!target || target === sessionId) void sendMessage(message);
    }
    window.addEventListener("elodyne:chat-inject", handler);
    return () => window.removeEventListener("elodyne:chat-inject", handler);
  }, [sessionId, sendMessage]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [state.messages.length, state.streamBuffer]);

  return (
    <div className="chat-root">
      {/* ── Message list ───────────────────────────────────────────── */}
      <div className="chat-messages">
        {state.messages.length === 0 && !state.streaming && (
          <div className="chat-empty">
            <span className="chat-empty-hint">¿En qué te ayudo?</span>
            <div className="chat-suggestions">
              {[
                "¿Qué puedes hacer?",
                "Muéstrame el estado del sistema",
                "Busca noticias recientes",
              ].map(prompt => (
                <button
                  key={prompt}
                  className="chat-suggestion"
                  onClick={() => void sendMessage(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {state.messages.map(msg => (
          <div key={msg.id} className={`chat-msg chat-msg--${msg.role}`}>
            <MessageBubble msg={msg} />
          </div>
        ))}

        {state.activeTool && (
          <div className="chat-tool-call">
            <span className="chat-tool-icon">⚙</span>
            <span className="chat-tool-name">{state.activeTool.tool}</span>
            {state.activeTool.status === "running" && <span className="chat-tool-spinner" />}
            {state.activeTool.status === "done"    && <span className="chat-tool-done">✓</span>}
          </div>
        )}

        {pendingApprovals.map(req => (
          <ApprovalCard
            key={req.id}
            request={req}
            onApprove={() => approve(req.id)}
            onReject={(reason) => reject(req.id, reason)}
          />
        ))}

        {state.streaming && state.streamBuffer && (
          <div className="chat-msg chat-msg--assistant">
            <div className="chat-assistant-body chat-assistant-body--streaming">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{state.streamBuffer}</ReactMarkdown>
              <span className="chat-cursor" />
            </div>
          </div>
        )}

        {state.streaming && !state.streamBuffer && !state.activeTool && (
          <div className="chat-msg chat-msg--assistant">
            <div className="chat-bubble chat-bubble--thinking">
              <span className="chat-dot" />
              <span className="chat-dot" />
              <span className="chat-dot" />
            </div>
          </div>
        )}

        {state.error && <div className="chat-error">{state.error}</div>}

        <div ref={bottomRef} />
      </div>

      {/* ── Input bar ──────────────────────────────────────────────── */}
      <div className={`chat-input-bar${state.streaming ? " chat-input-bar--streaming" : ""}`}>
        <textarea
          ref={textareaRef}
          className="chat-textarea"
          placeholder="Escribe un mensaje… (Enter para enviar)"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onInput={handleInput}
          rows={1}
          disabled={state.streaming}
        />
        {state.streaming ? (
          <button className="chat-send-btn chat-send-btn--abort" onClick={abort} title="Detener">■</button>
        ) : (
          <button
            className="chat-send-btn"
            onClick={handleSend}
            disabled={!input.trim()}
            title="Enviar (Enter)"
          >↑</button>
        )}
        <SttButton
          sttState={sttState}
          onStart={startRecording}
          onStop={stopRecording}
        />
      </div>
    </div>
  );
}
