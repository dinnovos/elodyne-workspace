import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { readDroppedFile } from "./desktopFiles";

/** jsdom's File has no `text()`. */
const textOf = (file: File) => new Promise<string>(resolve => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(file);
});

beforeEach(() => { invoke.mockReset(); });

describe("readDroppedFile", () => {
  it("asks the app for the bytes of the path and names the file as on disk", async () => {
    const text = "# Acta\nAcordamos algo ñ";
    invoke.mockResolvedValue(new TextEncoder().encode(text).buffer);
    const file = await readDroppedFile("C:\\Reuniones\\Acta 10 dic.md");
    expect(invoke).toHaveBeenCalledWith("read_dropped_text", { path: "C:\\Reuniones\\Acta 10 dic.md" });
    expect(file.name).toBe("Acta 10 dic.md");
    expect(await textOf(file)).toBe(text);
  });

  it("passes on why the app refused, as the person should read it", async () => {
    invoke.mockRejectedValue("solo se aceptan archivos .md, .markdown y .txt");
    // Tauri rejects with the command's message as plain text, not with an Error.
    let caught: unknown;
    try {
      await readDroppedFile("C:\\x\\informe.docx");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe("solo se aceptan archivos .md, .markdown y .txt");
  });
});
