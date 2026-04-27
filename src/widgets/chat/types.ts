export type MessageRole = "user" | "assistant";

export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  createdAt: Date;
}

export interface ToolCall {
  id: string;
  tool: string;
  callId: string;
  status: "running" | "done";
  preview?: string;
}

export interface ChatState {
  sessionId: string;
  messages: Message[];
  activeTool: ToolCall | null;
  streaming: boolean;
  /** Partial text being streamed from the assistant */
  streamBuffer: string;
  error: string | null;
}

// ── SSE event shapes from /api/v1/chat/stream ─────────────────────────────

export interface SseToken     { type: "token";      content: string }
export interface SseThinking  { type: "thinking";   round: number; max_rounds: number }
export interface SseToolStart { type: "tool_start"; tool: string; call_id: string }
export interface SseToolDone  { type: "tool_done";  tool: string; call_id: string; preview: string }
export interface SseDone      { type: "done";       response: string; tokens_input: number; tokens_output: number }
export interface SseError     { type: "error";      message: string }

export type SseEvent =
  | SseToken | SseThinking | SseToolStart | SseToolDone | SseDone | SseError;

// ── Approval event from /api/v1/approvals/stream ──────────────────────────

export interface ApprovalRequest {
  id: string;
  tool_name: string;
  risk_level: number;
  args_json: string;
}
