import { useCallback, useEffect, useState } from "react";
import { SERVER_URL } from "../../config";
import type { ApprovalRequest } from "./types";

export function useApprovals() {
  const [pending, setPending] = useState<ApprovalRequest[]>([]);

  useEffect(() => {
    const es = new EventSource(`${SERVER_URL}/api/v1/approvals/stream`);

    es.addEventListener("approval_request", (e: MessageEvent) => {
      try {
        const req = JSON.parse(e.data as string) as ApprovalRequest;
        setPending(p => p.some(r => r.id === req.id) ? p : [...p, req]);
      } catch {
        // ignore malformed event
      }
    });

    return () => es.close();
  }, []);

  const approve = useCallback(async (id: string) => {
    setPending(p => p.filter(r => r.id !== id));
    try {
      await fetch(`${SERVER_URL}/api/v1/approvals/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: true }),
      });
    } catch {
      // 410 = timeout already fired; optimistic remove is correct
    }
  }, []);

  const reject = useCallback(async (id: string, reason?: string) => {
    setPending(p => p.filter(r => r.id !== id));
    try {
      await fetch(`${SERVER_URL}/api/v1/approvals/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: false, reason: reason ?? "rejected by operator" }),
      });
    } catch {
      // ignore — optimistic remove already applied
    }
  }, []);

  return { pending, approve, reject };
}
