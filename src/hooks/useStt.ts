import { useRef, useState } from "react";
import { SERVER_URL } from "../config";

export type SttState = "idle" | "recording" | "transcribing" | "error";

export function useStt(onText: (text: string) => void) {
  const [sttState, setSttState] = useState<SttState>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef   = useRef<Blob[]>([]);
  const streamRef   = useRef<MediaStream | null>(null);

  async function startRecording() {
    if (sttState !== "idle") return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      chunksRef.current = [];
      recorder.ondataavailable = e => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      recorder.start();
      setSttState("recording");
    } catch {
      setSttState("error");
      setTimeout(() => setSttState("idle"), 2000);
    }
  }

  async function stopRecording() {
    const recorder = recorderRef.current;
    if (!recorder || sttState !== "recording") return;

    await new Promise<void>(resolve => {
      recorder.onstop = () => resolve();
      recorder.stop();
    });

    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    recorderRef.current = null;

    const blob = new Blob(chunksRef.current, { type: "audio/webm" });
    chunksRef.current = [];

    if (blob.size < 1000) { setSttState("idle"); return; }

    setSttState("transcribing");
    try {
      const res = await fetch(`${SERVER_URL}/api/v1/voice/transcribe`, {
        method: "POST",
        headers: { "Content-Type": "audio/webm" },
        body: blob,
      });
      if (!res.ok) throw new Error(`${res.status}`);
      const data = await res.json() as { text?: string };
      if (data.text?.trim()) onText(data.text.trim());
      setSttState("idle");
    } catch {
      setSttState("error");
      setTimeout(() => setSttState("idle"), 2000);
    }
  }

  return { sttState, startRecording, stopRecording };
}
