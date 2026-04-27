// Voice session hook — manages a full-duplex voice session over WebSocket.
//
// Pipeline (inbound):  Microphone → ScriptProcessor → PCM 16kHz → WebSocket
// Pipeline (outbound): WebSocket → PCM 24kHz → AudioContext → Speaker
//
// Ported from elodyne-gui. The only change: SERVER_URL comes from config.ts
// instead of an env var (desktop connects to a local server without auth).

import { useCallback, useEffect, useRef, useState } from "react";
import { SERVER_URL } from "../config";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type VoiceSessionState =
  | "idle"        // no active session
  | "connecting"  // WebSocket opening
  | "active"      // session live, microphone recording
  | "closing"     // graceful shutdown in progress
  | "error";      // terminal error — can retry

export interface VoiceSessionHook {
  state: VoiceSessionState;
  transcript: string;
  error: string | null;
  start: (sessionId: string, userId: string, activation?: "manual" | "wake_word") => Promise<void>;
  stop: () => void;
  isSpeaking: boolean;
  isListening: boolean;
}

export interface VoiceSessionOptions {
  onChatText?: (content: string, sessionId: string) => void;
  onTranscriptFinal?: (role: string, text: string) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toWsUrl(serverUrl: string): string {
  return serverUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
}

function pcmToAudioBuffer(ctx: AudioContext, pcmBase64: string): AudioBuffer {
  const raw = atob(pcmBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const samples = new Int16Array(bytes.buffer);
  const buffer = ctx.createBuffer(1, samples.length, 24000);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768.0;
  return buffer;
}

function float32ToPcmBase64(samples: Float32Array): string {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s * 32767;
  }
  const bytes = new Uint8Array(pcm.buffer);
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function resampleTo16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === 16000) return input;
  const ratio = fromRate / 16000;
  const outLen = Math.round(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const lo = Math.floor(srcIdx);
    const hi = Math.min(lo + 1, input.length - 1);
    const frac = srcIdx - lo;
    out[i] = input[lo] * (1 - frac) + input[hi] * frac;
  }
  return out;
}

const MAX_WS_BUFFERED_BYTES = 65_536;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useVoiceSession(options?: VoiceSessionOptions): VoiceSessionHook {
  const [state, setState] = useState<VoiceSessionState>("idle");
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isListening, setIsListening] = useState(false);

  const onChatTextRef = useRef(options?.onChatText);
  onChatTextRef.current = options?.onChatText;
  const onTranscriptFinalRef = useRef(options?.onTranscriptFinal);
  onTranscriptFinalRef.current = options?.onTranscriptFinal;

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const speakingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const releaseAll = useCallback(() => {
    if (processorRef.current) {
      try { processorRef.current.disconnect(); } catch { /* ignore */ }
      processorRef.current = null;
    }
    if (sourceRef.current) {
      try { sourceRef.current.disconnect(); } catch { /* ignore */ }
      sourceRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      try { void audioCtxRef.current.close(); } catch { /* ignore */ }
      audioCtxRef.current = null;
    }
    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try { ws.close(1000, "session_ended"); } catch { /* ignore */ }
      }
    }
    if (speakingTimerRef.current) {
      clearTimeout(speakingTimerRef.current);
      speakingTimerRef.current = null;
    }
    nextPlayTimeRef.current = 0;
    setIsListening(false);
    setIsSpeaking(false);
  }, []);

  const scheduleAudioChunk = useCallback((pcmBase64: string) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    let buffer: AudioBuffer;
    try {
      buffer = pcmToAudioBuffer(ctx, pcmBase64);
    } catch {
      return;
    }
    const startAt = Math.max(ctx.currentTime + 0.05, nextPlayTimeRef.current);
    nextPlayTimeRef.current = startAt + buffer.duration;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(startAt);
    setIsSpeaking(true);
    if (speakingTimerRef.current) clearTimeout(speakingTimerRef.current);
    const delay = (startAt - ctx.currentTime + buffer.duration + 0.1) * 1000;
    speakingTimerRef.current = setTimeout(() => {
      if (nextPlayTimeRef.current <= ctx.currentTime + 0.15) setIsSpeaking(false);
    }, Math.max(0, delay));
  }, []);

  const startMicrophone = useCallback((stream: MediaStream, ws: WebSocket, sampleRate: number) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) return;
      const raw = event.inputBuffer.getChannelData(0);
      const resampled = resampleTo16k(raw, sampleRate);
      ws.send(JSON.stringify({ type: "audio", data: float32ToPcmBase64(resampled) }));
    };
    source.connect(processor);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
    sourceRef.current = source;
    processorRef.current = processor;
    setIsListening(true);
  }, []);

  const start = useCallback(async (
    sessionId: string,
    userId: string,
    activation: "manual" | "wake_word" = "manual",
  ) => {
    if (state !== "idle" && state !== "error") return;
    setState("connecting");
    setError(null);
    setTranscript("");

    const wsUrl = new URL(`${toWsUrl(SERVER_URL)}/api/v1/voice/session`);

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setState("error");
      setError(err instanceof Error ? err.message : "No se pudo acceder al micrófono");
      return;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl.toString());
    } catch (err) {
      stream.getTracks().forEach(t => t.stop());
      setState("error");
      setError(err instanceof Error ? err.message : "No se pudo abrir WebSocket");
      return;
    }

    streamRef.current = stream;
    wsRef.current = ws;
    const ctx = new AudioContext();
    audioCtxRef.current = ctx;
    const sampleRate = ctx.sampleRate;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "start", session_id: sessionId, user_id: userId, activation }));
      startMicrophone(stream, ws, sampleRate);
      setState("active");
    };

    ws.onmessage = (event: MessageEvent) => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(event.data as string) as Record<string, unknown>; }
      catch { return; }

      switch (msg.type) {
        case "audio":
          if (typeof msg.data === "string") scheduleAudioChunk(msg.data);
          break;
        case "transcript": {
          const text = typeof msg.text === "string" ? msg.text : "";
          const role = typeof msg.role === "string" ? msg.role : "assistant";
          if (msg.is_final === true && text) {
            const prefix = role === "user" ? "› " : "◀ ";
            setTranscript(prev => prev ? `${prev}\n${prefix}${text}` : `${prefix}${text}`);
            onTranscriptFinalRef.current?.(role, text);
          }
          break;
        }
        case "chat_text": {
          const content = typeof msg.content === "string" ? msg.content : "";
          const sessionId = typeof msg.session_id === "string" ? msg.session_id : "";
          if (content && sessionId) onChatTextRef.current?.(content, sessionId);
          break;
        }
        case "session_ended":
          setState("closing");
          releaseAll();
          setState("idle");
          break;
        case "error":
          setError(typeof (msg as { message?: string }).message === "string"
            ? (msg as { message: string }).message
            : "Error de sesión de voz");
          setState("error");
          releaseAll();
          break;
      }
    };

    ws.onerror = () => {
      setError(prev => prev ?? "Error de conexión WebSocket");
      setState("error");
      releaseAll();
    };

    ws.onclose = (event: CloseEvent) => {
      if (event.code === 1000) return;
      setError(prev => prev ?? `Conexión cerrada inesperadamente (${event.code})`);
      setState("error");
      releaseAll();
    };
  }, [state, startMicrophone, scheduleAudioChunk, releaseAll]);

  const stop = useCallback(() => {
    if (state === "idle") return;
    setState("closing");
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      try { wsRef.current.send(JSON.stringify({ type: "stop" })); } catch { /* ignore */ }
    }
    releaseAll();
    setState("idle");
  }, [state, releaseAll]);

  useEffect(() => () => { releaseAll(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return { state, transcript, error, start, stop, isSpeaking, isListening };
}
