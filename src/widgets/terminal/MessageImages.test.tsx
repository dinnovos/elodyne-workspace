import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./transcriptApi", async importOriginal => {
  const real = await importOriginal<typeof import("./transcriptApi")>();
  return { ...real, fetchMessageImage: vi.fn() };
});

import { HttpError } from "../../lib/api/client";
import { flush } from "../history/testing";
import * as api from "./transcriptApi";
import { MessageImages, imageProblem, textWithoutImages } from "./MessageImages";

const fetchMessageImage = vi.mocked(api.fetchMessageImage);
const images = [{ n: 0, name: "shot.png", matched: '"C:\\tmp\\shot.png"' }];
const createUrl = vi.fn(() => "blob:fake");
const revokeUrl = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  fetchMessageImage.mockReset().mockResolvedValue(new Blob(["x"], { type: "image/png" }));
  createUrl.mockClear();
  revokeUrl.mockClear();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createUrl });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeUrl });
});
afterEach(() => { vi.useRealTimers(); });

async function show() {
  const view = render(<MessageImages projectId="p" session="s" seq={4} images={images} />);
  await flush();
  return view;
}

describe("textWithoutImages", () => {
  it("takes out the place each picture was named and tidies what is left", () => {
    expect(textWithoutImages('mira "C:\\tmp\\shot.png" por favor', images)).toBe("mira por favor");
    expect(textWithoutImages('"C:\\tmp\\shot.png"', images)).toBe("");
  });
  it("leaves a message without pictures as it is", () => {
    expect(textWithoutImages("a  b", undefined)).toBe("a  b");
    expect(textWithoutImages("a  b", [])).toBe("a  b");
  });
});

describe("MessageImages", () => {
  it("asks for the picture by message and number and shows it as a thumbnail", async () => {
    await show();
    expect(fetchMessageImage).toHaveBeenCalledWith("p", "s", 4, 0);
    expect(screen.getByRole("img", { name: "shot.png" }).getAttribute("src")).toBe("blob:fake");
  });

  it("opens it larger on click and closes with Esc, giving focus back to the thumbnail", async () => {
    await show();
    const thumb = screen.getByRole("button", { name: /Ver shot.png/ });
    thumb.focus();
    fireEvent.click(thumb);
    const dialog = screen.getByRole("dialog", { name: "shot.png" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cerrar imagen" }));
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(thumb);
  });

  it("closes with the button and with a click outside, not with a click on the picture", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: /Ver shot.png/ }));
    fireEvent.mouseDown(screen.getAllByRole("img", { name: "shot.png" })[1]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar imagen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ver shot.png/ }));
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement as HTMLElement);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says when the picture is gone, too big or could not be read", async () => {
    fetchMessageImage.mockRejectedValue(new HttpError("x", 404));
    await show();
    expect(screen.getByText("La imagen ya no está.")).toBeTruthy();
    expect(imageProblem(new HttpError("x", 413))).toMatch(/pesa demasiado/);
    expect(imageProblem(new Error("network"))).toMatch(/No se pudo/);
  });

  it("frees the picture's address when it goes away", async () => {
    const { unmount } = await show();
    unmount();
    expect(revokeUrl).toHaveBeenCalledWith("blob:fake");
  });
});
