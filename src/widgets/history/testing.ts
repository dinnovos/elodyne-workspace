// Helpers shared by the History tests (not part of the app).

import { act } from "@testing-library/react";
import { vi } from "vitest";

/** Lets pending promises and zero-delay timers settle, inside React's act. */
export async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Moves the fake clock, letting what that triggers settle. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** What the server's canvas channel does when something changed. */
export function emitChange(resource = "memory"): void {
  window.dispatchEvent(new CustomEvent("elodyne:data-changed", { detail: { resource } }));
}
