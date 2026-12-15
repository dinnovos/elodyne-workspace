import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvailableUpdate } from "../lib/appUpdate";

const checkForUpdate = vi.fn<() => Promise<AvailableUpdate | null>>();
const isWindowShown = vi.fn<() => Promise<boolean>>();
vi.mock("../lib/appUpdate", () => ({
  checkForUpdate: () => checkForUpdate(),
  isWindowShown: () => isWindowShown(),
}));
vi.mock("./toastStore", () => ({ showToast: vi.fn() }));

import { resetUpdateFlow, runUpdateCheck } from "./appUpdateFlow";
import { confirm, isConfirmOpen, resolveConfirm } from "./useConfirm";

type FakeUpdate = AvailableUpdate & { install: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };

function fakeUpdate(version = "0.2.0"): FakeUpdate {
  return { version, install: vi.fn().mockResolvedValue(undefined), dismiss: vi.fn().mockResolvedValue(undefined) };
}

describe("runUpdateCheck", () => {
  beforeEach(() => {
    resetUpdateFlow();
    checkForUpdate.mockReset();
    isWindowShown.mockReset().mockResolvedValue(true);
  });
  afterEach(() => {
    if (isConfirmOpen()) resolveConfirm(false);
    vi.restoreAllMocks();
  });

  it("offers a newer version", async () => {
    checkForUpdate.mockResolvedValue(fakeUpdate());
    expect(await runUpdateCheck({ manual: true })).toEqual({ outcome: "offered" });
    expect(isConfirmOpen()).toBe(true);
  });

  it("says the app is up to date, without a dialog", async () => {
    checkForUpdate.mockResolvedValue(null);
    expect(await runUpdateCheck({ manual: true })).toEqual({ outcome: "up-to-date" });
    expect(isConfirmOpen()).toBe(false);
  });

  it("offers again a version put off when the person asks for the check", async () => {
    const update = fakeUpdate();
    checkForUpdate.mockResolvedValue(update);
    await runUpdateCheck({ manual: false });
    resolveConfirm(false);

    expect((await runUpdateCheck({ manual: false })).outcome).toBe("up-to-date");
    expect(isConfirmOpen()).toBe(false);

    expect((await runUpdateCheck({ manual: true })).outcome).toBe("offered");
    expect(isConfirmOpen()).toBe(true);
  });

  it("does not wait for the window when the person asked (they are looking at it)", async () => {
    isWindowShown.mockResolvedValue(false);
    checkForUpdate.mockResolvedValue(fakeUpdate());
    expect((await runUpdateCheck({ manual: true })).outcome).toBe("offered");
  });

  it("holds a scheduled check back while the window is hidden, without asking the server", async () => {
    isWindowShown.mockResolvedValue(false);
    checkForUpdate.mockResolvedValue(fakeUpdate());
    expect(await runUpdateCheck({ manual: false })).toEqual({ outcome: "busy" });
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it("is busy while another dialog is open, and does not replace it", async () => {
    confirm({ message: "otra cosa", onConfirm: () => {} });
    checkForUpdate.mockResolvedValue(fakeUpdate());
    expect(await runUpdateCheck({ manual: true })).toEqual({ outcome: "busy" });
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it("is busy while an installation runs", async () => {
    let finish: () => void = () => {};
    const update = fakeUpdate();
    update.install.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    checkForUpdate.mockResolvedValue(update);
    await runUpdateCheck({ manual: true });
    resolveConfirm(true);

    expect(await runUpdateCheck({ manual: true })).toEqual({ outcome: "busy" });
    finish();
  });

  it("reports why the server could not be asked", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    checkForUpdate.mockRejectedValue(new Error("offline"));
    expect(await runUpdateCheck({ manual: true })).toEqual({ outcome: "failed", reason: "offline" });
  });

  it("lets go of the update when it was cancelled during the check", async () => {
    const update = fakeUpdate();
    checkForUpdate.mockResolvedValue(update);
    expect((await runUpdateCheck({ manual: false, isCancelled: () => true })).outcome).toBe("busy");
    expect(update.dismiss).toHaveBeenCalledTimes(1);
    expect(isConfirmOpen()).toBe(false);
  });
});
