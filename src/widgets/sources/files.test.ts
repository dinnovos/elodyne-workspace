import { describe, expect, it } from "vitest";
import { ACCEPT_ATTRIBUTE, checkFile } from "./files";

const MAX = 2 * 1024 * 1024;

describe("checkFile", () => {
  it("accepts the text kinds, whatever the case of the extension", () => {
    for (const name of ["acta.md", "ACTA.MD", "notas.markdown", "correo.txt", "a.b.c.TXT"]) expect(checkFile({ name, size: 10 }, MAX), name).toBeNull();
  });

  it("refuses what is not text, by its name", () => {
    for (const name of ["informe.docx", "datos.xlsx", "x.pdf", "script.sh", "noextension", "acta.md.exe", "md", ".md.bak"]) {
      expect(checkFile({ name, size: 10 }, MAX), name).toMatch(/solo se aceptan/);
    }
  });

  it("refuses an empty file and one past the limit, and the limit itself is allowed", () => {
    expect(checkFile({ name: "a.md", size: 0 }, MAX)).toBe("el archivo está vacío");
    expect(checkFile({ name: "a.md", size: MAX + 1 }, MAX)).toBe("pesa más de 2 MB");
    expect(checkFile({ name: "a.md", size: MAX }, MAX)).toBeNull();
  });

  it("leaves the size to the server until it has said its limit", () => {
    expect(checkFile({ name: "a.md", size: 50_000_000 }, null)).toBeNull();
  });

  it("offers the file picker the same kinds", () => {
    expect(ACCEPT_ATTRIBUTE).toBe(".md,.markdown,.txt");
  });
});
