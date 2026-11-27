import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({ id: "p1" as string | null }));
const desktop = vi.hoisted(() => ({
  addWidget: vi.fn(() => "widget-1"),
  setMinimized: vi.fn(),
  bringToFront: vi.fn(),
}));
vi.mock("../../canvas/layout/store", () => ({
  useDesktopProjectId: () => project.id,
  useDesktopStore: { getState: () => desktop },
}));
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchReviewCount: vi.fn() };
});

import * as api from "./api";
import { deferred } from "../history/fixtures";
import { advance, emitChange, flush } from "../history/testing";
import { ReviewBadge } from "./ReviewBadge";
import { useReviewCount } from "./useReviewCount";
import { renderHook, act } from "@testing-library/react";

const fetchReviewCount = vi.mocked(api.fetchReviewCount);

beforeEach(() => {
  vi.useFakeTimers();
  project.id = "p1";
  fetchReviewCount.mockReset();
  desktop.addWidget.mockClear();
  desktop.setMinimized.mockClear();
  desktop.bringToFront.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("the title bar's counter", () => {
  it("is not there when nothing waits, or when the desktop has no project", async () => {
    fetchReviewCount.mockResolvedValue({ open: 0 });
    const { container, rerender } = render(<ReviewBadge />);
    await flush();
    expect(container.querySelector(".rv-badge")).toBeNull();

    project.id = null;
    rerender(<ReviewBadge />);
    await flush();
    expect(container.querySelector(".rv-badge")).toBeNull();
  });

  it("says how many wait, in singular and plural", async () => {
    fetchReviewCount.mockResolvedValue({ open: 3 });
    render(<ReviewBadge />);
    await flush();
    expect(screen.getByRole("button").textContent).toBe("3 por revisar");

    fetchReviewCount.mockResolvedValue({ open: 1 });
    emitChange("reviews");
    await advance(900);
    expect(screen.getByRole("button").textContent).toBe("1 por revisar");
  });

  it("opens the inbox, bringing it to the front and out of the dock", async () => {
    fetchReviewCount.mockResolvedValue({ open: 2 });
    render(<ReviewBadge />);
    await flush();
    fireEvent.click(screen.getByRole("button"));
    expect(desktop.addWidget).toHaveBeenCalledWith("review");
    expect(desktop.setMinimized).toHaveBeenCalledWith("widget-1", false);
    expect(desktop.bringToFront).toHaveBeenCalledWith("widget-1");
  });

  it("appears when something is saved with a doubt, and goes when the last one is resolved", async () => {
    fetchReviewCount.mockResolvedValueOnce({ open: 0 });
    const { container } = render(<ReviewBadge />);
    await flush();
    fetchReviewCount.mockResolvedValueOnce({ open: 1 });
    emitChange("reviews");
    await advance(900);
    expect(container.querySelector(".rv-badge")).not.toBeNull();
    fetchReviewCount.mockResolvedValueOnce({ open: 0 });
    emitChange("reviews");
    await advance(900);
    expect(container.querySelector(".rv-badge")).toBeNull();
  });

  it("is labelled for a screen reader with what it does", async () => {
    fetchReviewCount.mockResolvedValue({ open: 4 });
    render(<ReviewBadge />);
    await flush();
    expect(screen.getByRole("button").getAttribute("aria-label")).toBe("4 por revisar: abrir la bandeja");
  });
});

describe("the count", () => {
  it("is zero without a project and asks nothing", async () => {
    const { result } = renderHook(() => useReviewCount(null));
    await flush();
    expect(result.current).toBe(0);
    expect(fetchReviewCount).not.toHaveBeenCalled();
  });

  it("turns a burst of changes into one read and ignores what is not about reviews", async () => {
    fetchReviewCount.mockResolvedValue({ open: 2 });
    renderHook(() => useReviewCount("p1"));
    await flush();
    for (let i = 0; i < 6; i++) {
      emitChange("memory");
      await advance(100);
    }
    await advance(1_000);
    expect(fetchReviewCount).toHaveBeenCalledTimes(2);
    emitChange("projects");
    await advance(2_000);
    expect(fetchReviewCount).toHaveBeenCalledTimes(2);
  });

  it("never lets an older answer overwrite a newer one", async () => {
    fetchReviewCount.mockResolvedValueOnce({ open: 1 });
    const { result } = renderHook(() => useReviewCount("p1"));
    await flush();
    const first = deferred<{ open: number }>();
    const second = deferred<{ open: number }>();
    fetchReviewCount.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    emitChange("reviews");
    await advance(900);
    emitChange("reviews");
    await advance(900);
    await act(async () => { second.resolve({ open: 5 }); });
    await act(async () => { first.resolve({ open: 2 }); });
    await flush();
    expect(result.current).toBe(5);
  });

  it("starts from zero in a new project, and keeps what it knew when the server fails", async () => {
    fetchReviewCount.mockResolvedValueOnce({ open: 4 });
    const { result, rerender } = renderHook(({ p }) => useReviewCount(p), { initialProps: { p: "p1" } });
    await flush();
    expect(result.current).toBe(4);

    fetchReviewCount.mockReturnValueOnce(deferred<{ open: number }>().promise);
    rerender({ p: "p2" });
    await flush();
    expect(result.current).toBe(0);

    fetchReviewCount.mockResolvedValueOnce({ open: 3 });
    emitChange("reviews");
    await advance(900);
    expect(result.current).toBe(3);
    fetchReviewCount.mockRejectedValueOnce(new Error("down"));
    emitChange("reviews");
    await advance(900);
    expect(result.current).toBe(3);
  });
});
