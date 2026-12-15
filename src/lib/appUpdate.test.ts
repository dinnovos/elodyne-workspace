import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const invoke = vi.fn(async (command: string) => { calls.push(`invoke:${command}`); });
const update = {
  version: "0.2.0",
  download: vi.fn(async () => { calls.push("download"); }),
  install: vi.fn(async () => { calls.push("install"); }),
  close: vi.fn(async () => { calls.push("close"); }),
};
const check = vi.fn();
const windowState = { visible: true, minimized: false };
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string) => invoke(c) }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: (options: unknown) => check(options) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isVisible: async () => windowState.visible,
    isMinimized: async () => windowState.minimized,
  }),
}));

function setTauri(on: boolean) {
  const target = window as unknown as Record<string, unknown>;
  if (on) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

async function load() {
  vi.resetModules();
  return import("./appUpdate");
}

describe("checkForUpdate", () => {
  beforeEach(() => {
    calls.length = 0;
    check.mockReset();
    invoke.mockClear();
    invoke.mockImplementation(async (command: string) => { calls.push(`invoke:${command}`); });
    for (const fn of [update.download, update.install, update.close]) fn.mockClear();
  });
  afterEach(() => setTauri(false));

  it("does nothing outside the desktop app", async () => {
    const { checkForUpdate } = await load();
    expect(await checkForUpdate()).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it("returns null when the app is up to date", async () => {
    setTauri(true);
    check.mockResolvedValue(null);
    const { checkForUpdate } = await load();
    expect(await checkForUpdate()).toBeNull();
  });

  it("gives the check a timeout so a hung connection cannot stop the checks", async () => {
    setTauri(true);
    check.mockResolvedValue(null);
    const { checkForUpdate, UPDATE_CHECK_TIMEOUT_MS } = await load();
    await checkForUpdate();
    expect(check).toHaveBeenCalledWith({ timeout: UPDATE_CHECK_TIMEOUT_MS });
  });

  it("downloads, stops the sidecar, then installs, in that order", async () => {
    setTauri(true);
    check.mockResolvedValue(update);
    const { checkForUpdate } = await load();
    const found = await checkForUpdate();
    expect(found?.version).toBe("0.2.0");
    await found?.install();
    expect(calls).toEqual(["download", "invoke:prepare_for_update", "install"]);
  });

  it("lets go of the update and leaves the sidecar alone when the download fails", async () => {
    setTauri(true);
    check.mockResolvedValue(update);
    update.download.mockRejectedValueOnce(new Error("offline"));
    const { checkForUpdate } = await load();
    const found = await checkForUpdate();
    await expect(found?.install()).rejects.toThrow("offline");
    expect(calls).toEqual(["close"]);
  });

  it("brings the sidecar back when the installer fails", async () => {
    setTauri(true);
    check.mockResolvedValue(update);
    update.install.mockRejectedValueOnce(new Error("boom"));
    const { checkForUpdate } = await load();
    const found = await checkForUpdate();
    await expect(found?.install()).rejects.toThrow("boom");
    expect(calls).toContain("invoke:resume_core");
  });

  it("brings the sidecar back when stopping it fails half way", async () => {
    setTauri(true);
    check.mockResolvedValue(update);
    invoke.mockImplementation(async (command: string) => {
      calls.push(`invoke:${command}`);
      if (command === "prepare_for_update") throw new Error("stop failed");
    });
    const { checkForUpdate } = await load();
    const found = await checkForUpdate();
    await expect(found?.install()).rejects.toThrow("stop failed");
    expect(calls).toEqual(["download", "invoke:prepare_for_update", "invoke:resume_core"]);
    expect(update.install).not.toHaveBeenCalled();
  });

  it("says so when the sidecar cannot be brought back", async () => {
    setTauri(true);
    check.mockResolvedValue(update);
    update.install.mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    invoke.mockImplementation(async (command: string) => {
      if (command === "resume_core") throw new Error("port busy");
    });
    const { checkForUpdate } = await load();
    const found = await checkForUpdate();
    await expect(found?.install()).rejects.toThrow(/boom.*cierra y abre Elodyne/);
  });

  it("closes the handle when dismissed", async () => {
    setTauri(true);
    check.mockResolvedValue(update);
    const { checkForUpdate } = await load();
    const found = await checkForUpdate();
    await found?.dismiss();
    expect(update.close).toHaveBeenCalledTimes(1);
  });
});

describe("isWindowShown", () => {
  afterEach(() => {
    setTauri(false);
    windowState.visible = true;
    windowState.minimized = false;
  });

  it("answers true outside the desktop app", async () => {
    const { isWindowShown } = await load();
    expect(await isWindowShown()).toBe(true);
  });

  it("answers false when the window is hidden in the tray", async () => {
    setTauri(true);
    windowState.visible = false;
    const { isWindowShown } = await load();
    expect(await isWindowShown()).toBe(false);
  });

  it("answers false when the window is minimized", async () => {
    setTauri(true);
    windowState.minimized = true;
    const { isWindowShown } = await load();
    expect(await isWindowShown()).toBe(false);
  });

  it("answers true when the window is shown", async () => {
    setTauri(true);
    const { isWindowShown } = await load();
    expect(await isWindowShown()).toBe(true);
  });
});
