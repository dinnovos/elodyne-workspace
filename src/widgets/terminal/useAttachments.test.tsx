import { act, renderHook } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./attachments", async importOriginal => ({
  ...(await importOriginal<typeof import("./attachments")>()),
  uploadAttachment: vi.fn(),
}));

import { uploadAttachment } from "./attachments";
import { NOTICE_MS, useAttachments } from "./useAttachments";

function paste(container: HTMLElement, types: string[], files: File[]): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types, files } });
  container.dispatchEvent(event);
  return event;
}

const png = () => new File(["x"], "shot.png", { type: "image/png" });

describe("useAttachments: pasting", () => {
  let container: HTMLDivElement;
  const typeText = vi.fn<(text: string) => boolean>();

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.append(container);
    typeText.mockReset().mockReturnValue(true);
    vi.mocked(uploadAttachment).mockReset().mockResolvedValue("C:\\a b\\pasted-1.png");
  });
  afterEach(() => { container.remove(); vi.useRealTimers(); });

  const setup = (connected = true) => renderHook(() => useAttachments("t1", { current: container }, typeText, connected));
  const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };

  it("saves a pasted image and types its path without Enter", async () => {
    const { result } = setup();
    const event = paste(container, ["Files"], [png()]);
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(uploadAttachment).toHaveBeenCalledWith("t1", expect.any(File));
    expect(typeText).toHaveBeenCalledWith('"C:\\a b\\pasted-1.png" ');
    expect(result.current.notice?.tone).toBe("info");
  });

  it("leaves a paste that carries text to the terminal", async () => {
    setup();
    const event = paste(container, ["text/plain", "Files"], [png()]);
    await flush();
    expect(event.defaultPrevented).toBe(false);
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it("ignores a paste of files that are not images", async () => {
    setup();
    const event = paste(container, ["Files"], [new File(["x"], "a.zip", { type: "application/zip" })]);
    await flush();
    expect(event.defaultPrevented).toBe(false);
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it("tells the person when the image could not be kept, and types nothing", async () => {
    vi.mocked(uploadAttachment).mockRejectedValue(new Error("La imagen pesa más de 10 MB"));
    const { result } = setup();
    paste(container, ["Files"], [png()]);
    await flush();
    expect(typeText).not.toHaveBeenCalled();
    expect(result.current.notice).toEqual({ tone: "error", text: "La imagen pesa más de 10 MB" });
  });

  it("points at the attachments folder when the path of a kept image cannot be typed", async () => {
    vi.mocked(uploadAttachment).mockResolvedValue("C:\Users\a$b\pasted-1.png");
    const { result } = setup();
    paste(container, ["Files"], [png()]);
    await flush();
    expect(typeText).not.toHaveBeenCalled();
    expect(result.current.notice?.text).toContain("ELODYNE_ATTACHMENTS_DIR");
  });

  it("keeps nothing while the terminal is not connected", async () => {
    const { result } = setup(false);
    const event = paste(container, ["Files"], [png()]);
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(result.current.notice?.tone).toBe("error");
  });

  it("says so when the terminal is not connected", async () => {
    typeText.mockReturnValue(false);
    const { result } = setup();
    paste(container, ["Files"], [png()]);
    await flush();
    expect(result.current.notice?.tone).toBe("error");
  });

  it("types the images that were kept when a later one fails", async () => {
    vi.mocked(uploadAttachment)
      .mockResolvedValueOnce("C:\\a\\one.png")
      .mockRejectedValueOnce(new Error("La imagen pesa más de 10 MB"));
    const { result } = setup();
    paste(container, ["Files"], [png(), png()]);
    await flush();
    expect(typeText).toHaveBeenCalledWith('"C:\\a\\one.png" ');
    expect(result.current.notice?.tone).toBe("error");
  });

  it("keeps an error until it is closed", async () => {
    typeText.mockReturnValue(false);
    const { result } = setup();
    paste(container, ["Files"], [png()]);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(NOTICE_MS * 3); });
    expect(result.current.notice?.tone).toBe("error");
  });

  it("drops the notice after a while", async () => {
    const { result } = setup();
    paste(container, ["Files"], [png()]);
    await flush();
    expect(result.current.notice).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(NOTICE_MS); });
    expect(result.current.notice).toBeNull();
  });
});
