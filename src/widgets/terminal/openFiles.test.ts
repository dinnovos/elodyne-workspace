import { describe, expect, it } from "vitest";
import {
  closeFile, fileKey, fileName, kindOfFile, MAX_OPEN_FILES, openFile, problemOfStatus, TERMINAL_TAB, type FileRef,
} from "./openFiles";

const file = (path: string, root = "main"): FileRef => ({ root, path });

describe("what the viewer shows a file as", () => {
  it("tells Markdown, text, pictures and PDF by the extension, whatever its case", () => {
    expect(kindOfFile("docs/Plan.MD")).toBe("markdown");
    expect(kindOfFile("a.markdown")).toBe("markdown");
    expect(kindOfFile("notas.txt")).toBe("text");
    expect(["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp"].map(kindOfFile)).toEqual(Array(5).fill("image"));
    expect(kindOfFile("guia.pdf")).toBe("pdf");
  });

  it("does not show anything else (a secret, a binary, a picture that can run script), nor a name with no extension, nor a dotted folder", () => {
    for (const path of ["dibujo.svg", "programa.exe", "README", ".env", "clave.pem", "carpeta.md/archivo", "a."]) expect(kindOfFile(path)).toBeNull();
  });

  it("names a file by its last part", () => {
    expect(fileName("docs/guia/a.md")).toBe("a.md");
    expect(fileName("a.md")).toBe("a.md");
  });
});

describe("the open files", () => {
  it("opens a file once: asking again brings the same tab forward", () => {
    const once = openFile([], file("a.md")).open;
    const twice = openFile(once, file("a.md"));
    expect(twice).toEqual({ open: once, ok: true });
    expect(openFile(once, file("a.md", "notas")).open).toHaveLength(2);
  });

  it("refuses a file past the limit and keeps what is open", () => {
    let open: FileRef[] = [];
    for (let n = 0; n < MAX_OPEN_FILES; n += 1) open = openFile(open, file(`f${n}.md`)).open;
    const refused = openFile(open, file("otro.md"));
    expect(refused.ok).toBe(false);
    expect(refused.open).toHaveLength(MAX_OPEN_FILES);
    expect(openFile(open, file("f0.md")).ok).toBe(true);
  });

  it("closing the tab on screen brings the left one forward, or the terminal", () => {
    const open = [file("a.md"), file("b.md"), file("c.md")];
    expect(closeFile(open, fileKey(open[1]), fileKey(open[1]))).toEqual({ open: [open[0], open[2]], active: fileKey(open[0]) });
    expect(closeFile(open, fileKey(open[0]), fileKey(open[0])).active).toBe(TERMINAL_TAB);
  });

  it("closing a tab that is not on screen leaves the one on screen", () => {
    const open = [file("a.md"), file("b.md")];
    expect(closeFile(open, fileKey(open[0]), fileKey(open[1]))).toEqual({ open: [open[1]], active: fileKey(open[1]) });
    expect(closeFile(open, "no:esta", TERMINAL_TAB)).toEqual({ open, active: TERMINAL_TAB });
  });
});

describe("why a file was not shown", () => {
  it("words each reason the server gives, and a fallback", () => {
    const words = [404, 403, 400, 413, 415, 422, 500, undefined].map(problemOfStatus);
    expect(words[0]).toBe("El archivo ya no está.");
    expect(words[1]).toBe(words[2]);
    expect(new Set(words).size).toBe(6);
    expect(words[7]).toBe("No pude leer el archivo.");
  });
});
