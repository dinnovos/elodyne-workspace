import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const getVersion = vi.fn<() => Promise<string>>();
vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => getVersion() }));

function setTauri(on: boolean) {
  const target = window as unknown as Record<string, unknown>;
  if (on) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

async function load() {
  vi.resetModules();
  return import("./useAppVersion");
}

describe("useAppVersion", () => {
  afterEach(() => {
    setTauri(false);
    getVersion.mockReset();
    vi.restoreAllMocks();
  });

  it("is null outside the desktop app and never asks for it", async () => {
    const { useAppVersion } = await load();
    const { result } = renderHook(() => useAppVersion());
    // The version is read after a dynamic import: give it time to happen, so that the test
    // fails if the hook asks for it anyway.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(result.current).toBeNull();
    expect(getVersion).not.toHaveBeenCalled();
  });

  it("gives the version of the desktop app", async () => {
    setTauri(true);
    getVersion.mockResolvedValue("0.2.0");
    const { useAppVersion } = await load();
    const { result } = renderHook(() => useAppVersion());
    await waitFor(() => expect(result.current).toBe("0.2.0"));
  });

  it("stays null, with a warning, when it cannot be read", async () => {
    setTauri(true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getVersion.mockRejectedValue(new Error("denied"));
    const { useAppVersion } = await load();
    const { result } = renderHook(() => useAppVersion());
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });
});
