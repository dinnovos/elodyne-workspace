// Wake word detection hook — uses the Web Speech API (SpeechRecognition).
//
// Continuously listens for a configurable phrase and fires a callback when
// detected. Auto-restarts after silence. Ported verbatim from elodyne-gui.

import { useCallback, useEffect, useRef, useState } from "react";

declare global {
  interface Window {
    SpeechRecognition?: typeof SpeechRecognition;
    webkitSpeechRecognition?: typeof SpeechRecognition;
  }
}

export interface WakeWordHook {
  isSupported: boolean;
  isListening: boolean;
  enable: (phrase: string, lang: string, onDetected: () => void, silenceTimeoutMs?: number) => void;
  disable: () => void;
}

export function useWakeWord(): WakeWordHook {
  const SpeechRecognitionCtor =
    (typeof window !== "undefined" &&
      (window.SpeechRecognition ?? window.webkitSpeechRecognition)) ||
    null;

  const [isSupported, setIsSupported] = useState(SpeechRecognitionCtor !== null);
  const [isListening, setIsListening] = useState(false);

  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const activeRef = useRef(false);
  const phraseRef = useRef("");
  const onDetectedRef = useRef<(() => void) | null>(null);
  const cooldownRef = useRef(false);
  const silenceTimeoutMsRef = useRef(200);

  const startRecognition = useCallback((lang: string) => {
    if (!SpeechRecognitionCtor || !activeRef.current || cooldownRef.current) return;

    const rec = new SpeechRecognitionCtor();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = lang;

    rec.onresult = (event: SpeechRecognitionEvent) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result.isFinal) continue;
        const text = result[0].transcript.trim().toLowerCase();
        const phrase = phraseRef.current.trim().toLowerCase();
        if (phrase && text.includes(phrase)) {
          cooldownRef.current = true;
          activeRef.current = false;
          rec.stop();
          setIsListening(false);
          onDetectedRef.current?.();
          setTimeout(() => { cooldownRef.current = false; }, 500);
        }
      }
    };

    rec.onerror = (event: SpeechRecognitionErrorEvent) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        setIsSupported(false);
        activeRef.current = false;
        setIsListening(false);
      }
    };

    rec.onstart = () => { setIsListening(true); };

    rec.onend = () => {
      setIsListening(false);
      if (activeRef.current && !cooldownRef.current) {
        setTimeout(() => { startRecognition(lang); }, silenceTimeoutMsRef.current);
      }
    };

    recognitionRef.current = rec;
    try { rec.start(); } catch { /* already running */ }
  }, [SpeechRecognitionCtor]);

  const enable = useCallback((
    phrase: string,
    lang: string,
    onDetected: () => void,
    silenceTimeoutMs?: number,
  ) => {
    if (!SpeechRecognitionCtor) return;
    phraseRef.current = phrase;
    onDetectedRef.current = onDetected;
    if (silenceTimeoutMs != null) silenceTimeoutMsRef.current = silenceTimeoutMs;
    if (activeRef.current) return;
    activeRef.current = true;
    cooldownRef.current = false;
    startRecognition(lang);
  }, [SpeechRecognitionCtor, startRecognition]);

  const disable = useCallback(() => {
    activeRef.current = false;
    cooldownRef.current = false;
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch { /* ignore */ }
      recognitionRef.current = null;
    }
    setIsListening(false);
  }, []);

  useEffect(() => () => {
    activeRef.current = false;
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch { /* ignore */ }
    }
  }, []);

  return { isSupported, isListening, enable, disable };
}
