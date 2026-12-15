import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvailableUpdate } from "../lib/appUpdate";

const checkForUpdate = vi.fn<() => Promise<AvailableUpdate | null>>();
const isWindowShown = vi.fn<() => Promise<boolean>>();
vi.mock("../lib/appUpdate", () => ({
  checkForUpdate: () => checkForUpdate(),
  isWindowShown: () => isWindowShown(),
}));
const showToast = vi.fn();
vi.mock("./toastStore", () => ({ showToast: (m: string) => showToast(m) }));

import {
  useAppUpdate,
  UPDATE_BUSY_RETRY_MS,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_FIRST_CHECK_DELAY_MS,
} from "./useAppUpdate";
import { confirm, isConfirmOpen, resolveConfirm } from "./useConfirm";
import { resetUpdateFlow } from "./appUpdateFlow";

type FakeUpdate = AvailableUpdate & { install: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };

function fakeUpdate(version = "0.2.0"): FakeUpdate {
  return { version, install: vi.fn().mockResolvedValue(undefined), dismiss: vi.fn().mockResolvedValue(undefined) };
}

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe("useAppUpdate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetUpdateFlow();
    checkForUpdate.mockReset();
    isWindowShown.mockReset().mockResolvedValue(true);
    showToast.mockReset();
  });
  afterEach(() => {
    if (isConfirmOpen()) resolveConfirm(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not check while disabled", async () => {
    renderHook(() => useAppUpdate(false));
    await advance(UPDATE_FIRST_CHECK_DELAY_MS + UPDATE_CHECK_INTERVAL_MS);
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it("asks first and installs only after the person confirms", async () => {
    const update = fakeUpdate();
    checkForUpdate.mockResolvedValue(update);
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    expect(isConfirmOpen()).toBe(true);
    expect(update.install).not.toHaveBeenCalled();

    resolveConfirm(true);
    await advance(0);
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("does not offer a version again after 'Más tarde'", async () => {
    const update = fakeUpdate();
    checkForUpdate.mockResolvedValue(update);
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    resolveConfirm(false);
    await advance(0);
    expect(update.dismiss).toHaveBeenCalledTimes(1);

    await advance(UPDATE_CHECK_INTERVAL_MS);
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
    expect(isConfirmOpen()).toBe(false);
  });

  it("remembers 'Más tarde' when the hook is turned off and on again", async () => {
    checkForUpdate.mockResolvedValue(fakeUpdate());
    const { rerender } = renderHook(({ on }) => useAppUpdate(on), { initialProps: { on: true } });

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    resolveConfirm(false);
    await advance(0);

    rerender({ on: false });
    rerender({ on: true });
    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
    expect(isConfirmOpen()).toBe(false);
  });

  it("keeps checking after a failed check", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    checkForUpdate.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null);
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    expect(warn).toHaveBeenCalled();
    expect(checkForUpdate).toHaveBeenCalledTimes(1);

    await advance(UPDATE_CHECK_INTERVAL_MS);
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
  });

  it("tells the person when the installation fails and does not offer that version again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const update = fakeUpdate();
    update.install.mockRejectedValue(new Error("disk full"));
    checkForUpdate.mockResolvedValue(update);
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    resolveConfirm(true);
    await advance(0);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    expect(update.dismiss).toHaveBeenCalledTimes(1);

    await advance(UPDATE_CHECK_INTERVAL_MS);
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
    expect(isConfirmOpen()).toBe(false);
  });

  it("does not check or ask while another dialog is open", async () => {
    confirm({ message: "otra cosa", onConfirm: () => {} });
    checkForUpdate.mockResolvedValue(fakeUpdate());
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    expect(checkForUpdate).not.toHaveBeenCalled();
    resolveConfirm(false);

    await advance(UPDATE_BUSY_RETRY_MS);
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
  });

  it("lets go of the update when a dialog opened during the check", async () => {
    const update = fakeUpdate();
    checkForUpdate.mockImplementation(async () => {
      confirm({ message: "otra cosa", onConfirm: () => {} });
      return update;
    });
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    expect(update.dismiss).toHaveBeenCalledTimes(1);
    expect(update.install).not.toHaveBeenCalled();
    resolveConfirm(false);

    checkForUpdate.mockResolvedValue(null);
    await advance(UPDATE_BUSY_RETRY_MS);
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
  });

  it("does not ask, nor even check, while the window is hidden", async () => {
    isWindowShown.mockResolvedValue(false);
    checkForUpdate.mockResolvedValue(fakeUpdate());
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    expect(checkForUpdate).not.toHaveBeenCalled();
    expect(isConfirmOpen()).toBe(false);

    isWindowShown.mockResolvedValue(true);
    await advance(UPDATE_BUSY_RETRY_MS);
    expect(isConfirmOpen()).toBe(true);
  });

  it("does not start a second check while an installation is running", async () => {
    let finish: () => void = () => {};
    const update = fakeUpdate();
    update.install.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    checkForUpdate.mockResolvedValue(update);
    renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    resolveConfirm(true);
    await advance(0);
    await advance(UPDATE_CHECK_INTERVAL_MS);
    expect(checkForUpdate).toHaveBeenCalledTimes(1);

    await act(async () => { finish(); });
  });

  it("lets go of the update when it unmounts during a check", async () => {
    const update = fakeUpdate();
    let answer: (value: AvailableUpdate) => void = () => {};
    checkForUpdate.mockImplementation(() => new Promise<AvailableUpdate>(resolve => { answer = resolve; }));
    const { unmount } = renderHook(() => useAppUpdate(true));

    await advance(UPDATE_FIRST_CHECK_DELAY_MS);
    unmount();
    await act(async () => { answer(update); });
    expect(update.dismiss).toHaveBeenCalledTimes(1);
    expect(isConfirmOpen()).toBe(false);
  });

  it("stops checking when it unmounts", async () => {
    checkForUpdate.mockResolvedValue(null);
    const { unmount } = renderHook(() => useAppUpdate(true));
    unmount();
    await advance(UPDATE_FIRST_CHECK_DELAY_MS + UPDATE_CHECK_INTERVAL_MS);
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});
