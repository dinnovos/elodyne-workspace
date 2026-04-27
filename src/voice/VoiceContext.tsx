// Global voice context — single instance of voice session and wake word
// detection shared across the entire canvas. Wrap CanvasRoot with VoiceProvider
// so any widget can call useVoice() without owning the session lifecycle.

import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import { useVoiceSession, type VoiceSessionState } from "./useVoiceSession";
import { useWakeWord } from "./useWakeWord";
import { SERVER_URL } from "../config";
import { sfx } from "../hooks/sfx";

// ---------------------------------------------------------------------------
// Voice status (fetched from server once on mount)
// ---------------------------------------------------------------------------

interface VoiceStatus {
  enabled: boolean;
  wake_word_phrase: string;
  wake_word_silence_timeout_ms: number;
  wake_word_visual_indicator: boolean;
  active_sessions: number;
  max_sessions: number;
}

// ---------------------------------------------------------------------------
// Farewell detection
// ---------------------------------------------------------------------------

const FAREWELL_PHRASES = [
  "esto es todo", "eso es todo", "chao", "chau", "adiós", "adios",
  "hasta luego", "hasta pronto", "hasta la próxima", "hasta la proxima",
  "bye", "nos vemos", "nada más", "nada mas", "me despido",
  "gracias chao", "gracias adiós", "gracias adios", "eso es todo gracias",
  "esto es todo gracias", "ya no necesito nada", "eso sería todo",
  "eso seria todo", "con eso es suficiente", "hasta ahora",
];

function isFarewell(text: string): boolean {
  const lower = text.toLowerCase().trim();
  return FAREWELL_PHRASES.some(p => lower.includes(p));
}

// Seconds of silence after agent finishes speaking before auto-closing.
const AUTO_CLOSE_SILENCE_MS = 8_000;

// ---------------------------------------------------------------------------
// Context shape
// ---------------------------------------------------------------------------

export interface VoiceContextValue {
  sessionState: VoiceSessionState;
  isSpeaking: boolean;
  isListening: boolean;
  transcript: string;
  error: string | null;
  wakeWordListening: boolean;
  wakeWordSupported: boolean;
  serverVoiceEnabled: boolean;
  wakeWordPhrase: string;
  startSession: (sessionId: string, userId: string, activation?: "manual" | "wake_word") => Promise<void>;
  stopSession: () => void;
  setOnChatText: (cb: ((content: string, sessionId: string) => void) | null) => void;
  setOnTranscriptFinal: (cb: ((role: string, text: string) => void) | null) => void;
}

const VoiceContext = createContext<VoiceContextValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function VoiceProvider({ children }: { children: ReactNode }) {
  const [serverStatus, setServerStatus] = useState<VoiceStatus | null>(null);

  const onChatTextRef = useRef<((content: string, sessionId: string) => void) | null>(null);
  const onTranscriptFinalRef = useRef<((role: string, text: string) => void) | null>(null);

  // Auto-close state
  const hasAgentSpokenRef = useRef(false);
  // Only close after silence if the user has spoken at least once in this session.
  // Prevents the greeting TTS from triggering the 8-second silence timer.
  const hasUserSpokenRef  = useRef(false);
  const silenceTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null);

  const voice = useVoiceSession({
    onChatText: useCallback((content: string, sessionId: string) => {
      onChatTextRef.current?.(content, sessionId);
    }, []),
    onTranscriptFinal: useCallback((role: string, text: string) => {
      onTranscriptFinalRef.current?.(role, text);
    }, []),
  });

  const wake = useWakeWord();

  // Fetch server voice status once on mount
  useEffect(() => {
    fetch(`${SERVER_URL}/api/v1/voice/status`)
      .then(r => r.ok ? r.json() as Promise<VoiceStatus> : null)
      .then(s => { if (s) setServerStatus(s); })
      .catch(() => { /* server may not be running yet */ });
  }, []);

  // Wake word lifecycle: enable when idle/error, disable when session active
  const phrase        = serverStatus?.wake_word_phrase ?? "";
  const silenceTimeout = serverStatus?.wake_word_silence_timeout_ms ?? 2000;

  useEffect(() => {
    if (!phrase || !serverStatus?.enabled) return;
    const isIdle = voice.state === "idle" || voice.state === "error";
    if (isIdle) {
      wake.enable(phrase, "es-CO", () => {
        setTimeout(() => {
          void voice.start("voice-titlebar", "desktop-user", "wake_word");
        }, 300);
      }, silenceTimeout);
    } else {
      wake.disable();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.state, phrase, silenceTimeout, serverStatus?.enabled]);

  // ── Auto-close: silence after agent speaks ───────────────────────────────
  useEffect(() => {
    // Reset tracking when session ends
    if (voice.state !== "active") {
      hasAgentSpokenRef.current = false;
      hasUserSpokenRef.current  = false;
      if (silenceTimerRef.current) {
        clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = null;
      }
      return;
    }

    if (voice.isSpeaking) {
      // Agent is speaking — mark it and cancel any pending silence timer
      hasAgentSpokenRef.current = true;
      if (silenceTimerRef.current) {
        clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = null;
      }
    } else if (hasAgentSpokenRef.current && hasUserSpokenRef.current && !silenceTimerRef.current) {
      // Agent finished speaking AND user has spoken at least once — start silence timer.
      // The hasUserSpokenRef guard prevents the greeting TTS from triggering the timer
      // before the user has had a chance to say anything.
      silenceTimerRef.current = setTimeout(() => {
        silenceTimerRef.current = null;
        voice.stop();
      }, AUTO_CLOSE_SILENCE_MS);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.isSpeaking, voice.state]);

  // ── Auto-close: farewell intent ──────────────────────────────────────────
  // Intercept user transcript lines and check for farewell phrases.
  // Give the agent 2 s to respond with a goodbye before tearing down.
  const stopRef = useRef(voice.stop);
  stopRef.current = voice.stop;

  const setOnChatText = useCallback((cb: ((content: string, sessionId: string) => void) | null) => {
    onChatTextRef.current = cb;
  }, []);

  const setOnTranscriptFinal = useCallback((cb: ((role: string, text: string) => void) | null) => {
    onTranscriptFinalRef.current = cb;
  }, []);

  // Override the hook's onTranscriptFinal to also do farewell detection and
  // silence-timer reset. When the user speaks, any pending auto-close timer
  // is cancelled — the user is clearly still engaged.
  const wrappedTranscriptFinal = useCallback((role: string, text: string) => {
    onTranscriptFinalRef.current?.(role, text);
    if (role === "user") {
      hasUserSpokenRef.current = true;
      if (silenceTimerRef.current) {
        clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = null;
      }
      if (isFarewell(text)) {
        // Let agent reply for up to 2 s then close
        setTimeout(() => stopRef.current(), 2_000);
      }
    }
  }, []);

  // Re-wire the voice session's transcript callback via a stable ref trick.
  // useVoiceSession reads onTranscriptFinalRef on every event, so we just
  // update what that ref points to — no need to recreate the hook.
  useEffect(() => {
    // Store the wrapped version so the hook picks it up on next transcript event
    const original = onTranscriptFinalRef.current;
    onTranscriptFinalRef.current = wrappedTranscriptFinal;
    return () => { onTranscriptFinalRef.current = original; };
  }, [wrappedTranscriptFinal]);

  // ── SFX: voice session state transitions ────────────────────────────────
  const prevStateRef = useRef<VoiceSessionState>("idle");
  useEffect(() => {
    const prev = prevStateRef.current;
    const curr = voice.state;
    if (prev !== curr) {
      if (curr === "active") sfx.voiceOn();
      if (prev === "active" && (curr === "idle" || curr === "closing" || curr === "error")) {
        sfx.voiceOff();
      }
      prevStateRef.current = curr;
    }
  }, [voice.state]);

  const value: VoiceContextValue = {
    sessionState: voice.state,
    isSpeaking: voice.isSpeaking,
    isListening: voice.isListening,
    transcript: voice.transcript,
    error: voice.error,
    wakeWordListening: wake.isListening,
    wakeWordSupported: wake.isSupported,
    serverVoiceEnabled: serverStatus?.enabled ?? false,
    wakeWordPhrase: phrase,
    startSession: voice.start,
    stopSession: voice.stop,
    setOnChatText,
    setOnTranscriptFinal,
  };

  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>;
}

// ---------------------------------------------------------------------------
// Consumer hook
// ---------------------------------------------------------------------------

export function useVoice(): VoiceContextValue {
  const ctx = useContext(VoiceContext);
  if (!ctx) throw new Error("useVoice must be used inside VoiceProvider");
  return ctx;
}
