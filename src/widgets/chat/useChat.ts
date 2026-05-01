import { useCallback, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { SERVER_URL } from "../../config";
import { notifySessionStarted } from "../_shared/sessionEvents";
import type { ChatState, Message, SseEvent, ToolCall } from "./types";

function msgId(): string {
  return `m-${crypto.randomUUID()}`;
}

function parseSseLine(line: string): SseEvent | null {
  if (!line.startsWith("data: ")) return null;
  try {
    return JSON.parse(line.slice(6)) as SseEvent;
  } catch {
    return null;
  }
}

export function useChat(sessionId: string, userId?: string) {
  const [state, setState] = useState<ChatState>({
    sessionId,
    messages: [],
    activeTool: null,
    streaming: false,
    streamBuffer: "",
    error: null,
  });

  const abortRef = useRef<AbortController | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/v1/sessions/${sessionId}/history`);
      if (!res.ok) return;
      const data = await res.json() as { messages: { role: string; content: string; created_at?: string }[] };
      const messages: Message[] = data.messages
        .filter(m => m.role === "user" || m.role === "assistant")
        .map(m => ({
          id: msgId(),
          role: m.role as "user" | "assistant",
          content: m.content,
          createdAt: m.created_at ? new Date(m.created_at) : new Date(),
        }));
      setState(s => ({ ...s, messages }));
    } catch {
      // Server not available yet — start with empty history
    }
  }, [sessionId]);

  const sendMessage = useCallback(async (text: string) => {
    if (!text.trim() || state.streaming) return;

    const isFirstMessage = state.messages.length === 0;

    // Optimistically add user message
    const userMsg: Message = {
      id: msgId(),
      role: "user",
      content: text.trim(),
      createdAt: new Date(),
    };

    setState(s => ({
      ...s,
      messages: [...s.messages, userMsg],
      streaming: true,
      streamBuffer: "",
      activeTool: null,
      error: null,
    }));

    abortRef.current = new AbortController();

    try {
      const res = await fetch(`${SERVER_URL}/api/v1/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, user_id: userId, message: text.trim() }),
        signal: abortRef.current.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`Server error: ${res.status}`);
      }

      const reader  = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        // Keep incomplete last line in buffer
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const event = parseSseLine(line.trim());
          if (!event) continue;

          switch (event.type) {
            case "token":
              setState(s => ({ ...s, streamBuffer: s.streamBuffer + event.content }));
              break;

            case "tool_start": {
              const tool: ToolCall = {
                id: msgId(),
                tool: event.tool,
                callId: event.call_id,
                status: "running",
              };
              setState(s => ({ ...s, activeTool: tool }));
              break;
            }

            case "tool_done":
              setState(s => ({
                ...s,
                activeTool: s.activeTool
                  ? { ...s.activeTool, status: "done", preview: event.preview }
                  : null,
              }));
              break;

            case "done": {
              const assistantMsg: Message = {
                id: msgId(),
                role: "assistant",
                content: event.response,
                createdAt: new Date(),
              };
              setState(s => ({
                ...s,
                messages: [...s.messages, assistantMsg],
                streaming: false,
                streamBuffer: "",
                activeTool: null,
              }));
              if (isFirstMessage) notifySessionStarted();
              break;
            }

            case "error":
              setState(s => ({
                ...s,
                streaming: false,
                streamBuffer: "",
                activeTool: null,
                error: event.message,
              }));
              break;
          }
        }
      }

      // Safety net: if the server closed the connection without sending a done/error
      // event (e.g. restart, network drop), salvage whatever is in the buffer.
      setState(s => {
        if (!s.streaming) return s;
        const content = s.streamBuffer.trim();
        if (content) {
          const msg: Message = { id: msgId(), role: "assistant", content, createdAt: new Date() };
          return { ...s, messages: [...s.messages, msg], streaming: false, streamBuffer: "", activeTool: null };
        }
        return { ...s, streaming: false, streamBuffer: "", activeTool: null };
      });

    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setState(s => ({
        ...s,
        streaming: false,
        streamBuffer: "",
        activeTool: null,
        error: (err as Error).message,
      }));
    }
  }, [sessionId, userId, state.streaming]);

  const abort = useCallback(() => {
    abortRef.current?.abort();
    setState(s => ({ ...s, streaming: false, streamBuffer: "", activeTool: null }));
  }, []);

  function makeInputHandlers(
    input: string,
    setInput: (v: string) => void,
    textareaRef: RefObject<HTMLTextAreaElement | null>,
  ) {
    function handleSend() {
      if (state.streaming) return;
      const text = input.trim();
      if (!text) return;
      setInput("");
      void sendMessage(text);
      if (textareaRef.current) textareaRef.current.style.height = "auto";
    }

    function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    }

    function handleInput() {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }

    return { handleSend, handleKeyDown, handleInput };
  }

  return { state, sendMessage, loadHistory, abort, makeInputHandlers };
}
