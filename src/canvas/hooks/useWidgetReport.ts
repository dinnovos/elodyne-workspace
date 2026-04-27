// useWidgetReport — lets each widget expose its internal state to the agent.
//
// Every widget should call this hook on every render with a snapshot of its
// relevant state. The data is written to the store's widgetStates map (not
// persisted to disk) and included in the canvas snapshot sent to the server
// via WebSocket, making it visible to the agent via canvas_state().
//
// Usage:
//   useWidgetReport(id, {
//     session_id: sessionId,
//     message_count: messages.length,
//     is_streaming: streaming,
//   });

import { useEffect } from "react";
import { useDesktopStore } from "../layout/store";

export function useWidgetReport(
  id: string,
  state: Record<string, unknown>,
): void {
  const setWidgetState = useDesktopStore(s => s.setWidgetState);
  // JSON.stringify as dep key: only updates when state content actually changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stateKey = JSON.stringify(state);
  useEffect(() => {
    setWidgetState(id, JSON.parse(stateKey) as Record<string, unknown>);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, stateKey]);
}
