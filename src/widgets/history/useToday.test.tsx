import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitItem, entityItem } from "./fixtures";
import { Timeline } from "./Timeline";
import { advance } from "./testing";
import { useToday } from "./useToday";
import type { HistoryData } from "./useHistory";

// The suite runs in America/Bogota (UTC-5): 04:59 UTC is 23:59 of the day before there.
const BEFORE_MIDNIGHT = new Date("2026-11-28T04:59:00Z");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BEFORE_MIDNIGHT);
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
});

const hide = (hidden: boolean) => Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
const wake = () => act(() => { document.dispatchEvent(new Event("visibilitychange")); });

describe("the viewer's day", () => {
  it("starts as today and turns over at local midnight, day after day", async () => {
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-11-27");

    await advance(30_000);
    expect(result.current).toBe("2026-11-27");
    await advance(40_000); // 00:00:10 on the 28th
    expect(result.current).toBe("2026-11-28");

    await advance(24 * 3_600_000);
    expect(result.current).toBe("2026-11-29");
  });

  it("catches up when a computer that slept through midnight is shown again", async () => {
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-11-27");
    // Slept eight hours: the clock moved, the timer did not get to fire.
    vi.setSystemTime(new Date("2026-11-28T13:00:00Z"));
    wake();
    expect(result.current).toBe("2026-11-28");
  });

  it("does not bother while the window is hidden", () => {
    const { result } = renderHook(() => useToday());
    hide(true);
    vi.setSystemTime(new Date("2026-11-28T13:00:00Z"));
    wake();
    expect(result.current).toBe("2026-11-27");
  });

  it("leaves no timer behind when it goes away", () => {
    const { unmount } = renderHook(() => useToday());
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the timeline's day labels", () => {
  const data = (): HistoryData => ({
    items: [
      // Newest first, as the data hook delivers them.
      entityItem("a", "Decidido esta noche", "2026-11-27T20:00:00+00:00"), // 15:00 on the 27th
      commitItem("2026-11-26", "Ana", ["a".repeat(40)], "2026-11-26T20:00:00+00:00"),
      entityItem("b", "Decidido anteayer", "2026-11-25T20:00:00+00:00"),
    ],
    summary: null, loading: false, loadingMore: false, hasMore: false, error: null, moreError: null,
    importing: false, importError: null, fresh: new Set(), loadMore: () => {}, retryMore: () => {},
  });
  const labels = () => [...document.querySelectorAll(".hw-day-label")].map(e => e.textContent);

  it("say 'Hoy' and 'Ayer' about the right days, and change by themselves at midnight", async () => {
    render(
      <Timeline
        data={data()} filters={{ kinds: null, person: null, q: "" }}
        selection={null} openedId={null} thread={null} reveal={null} onRevealed={() => {}} onSelect={() => {}} onOpen={() => {}} onOpenRelations={() => {}}
      />,
    );
    expect(labels()[0]).toBe("Hoy");
    expect(labels()[1]).toBe("Ayer");
    expect(labels()[2]).toMatch(/^mié 25 nov/);
    screen.getByText("Decidido esta noche");

    await advance(2 * 60_000); // past midnight
    expect(labels()[0]).toBe("Ayer");
    expect(labels()[1]).toMatch(/^jue 26 nov/);
    expect(labels()[2]).toMatch(/^mié 25 nov/);
  });
});
