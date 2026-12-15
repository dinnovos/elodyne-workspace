import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./filesApi", () => ({ fetchTree: vi.fn(), fetchProjectFile: vi.fn() }));

// The editor needs a real layout engine; what is checked here is when and how FileViewer hands it a file.
vi.mock("./CodeViewer", () => ({
  default: ({ text, language, label }: { text: string; language: string; label: string }) => (
    <pre data-testid="editor" data-language={language} aria-label={label}>{text}</pre>
  ),
}));

import { HttpError } from "../../lib/api/client";
import { flush } from "../history/testing";
import * as api from "./filesApi";
import { FileViewer } from "./FileViewer";

const fetchProjectFile = vi.mocked(api.fetchProjectFile);
/** jsdom's Blob cannot read itself as text (a browser's can). */
function blobOf(text: string, type = "text/plain"): Blob {
  return Object.assign(new Blob([text], { type }), { text: () => Promise.resolve(text) });
}

const create = vi.fn(() => "blob:fake");
const revoke = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  fetchProjectFile.mockReset();
  create.mockClear();
  revoke.mockClear();
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
});
afterEach(() => { vi.useRealTimers(); });

async function show(path: string, blob: Blob | Error) {
  if (blob instanceof Error) fetchProjectFile.mockRejectedValue(blob); else fetchProjectFile.mockResolvedValue(blob);
  const view = render(<FileViewer projectId="p1" file={{ root: "main", path }} />);
  await flush();
  return view;
}

describe("FileViewer", () => {
  it("asks for the file by folder and path, never an absolute one", async () => {
    await show("docs/plan.md", blobOf("# Plan"));
    expect(fetchProjectFile).toHaveBeenCalledWith("p1", "main", "docs/plan.md");
  });

  it("shows Markdown as headings and lists", async () => {
    const { container } = await show("plan.md", blobOf("# Plan\n\n- [x] hecho\n- [ ] pendiente\n"));
    expect(container.querySelector("h1")?.textContent).toBe("Plan");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
  });

  it("never renders HTML written in the file: scripts, handlers and frames come out as text", async () => {
    const hostile = '# t\n\n<script>window.pwned = 1</script>\n\n<img src=x onerror="window.pwned = 2">\n\n<iframe src="https://example.com"></iframe>\n\n[link](javascript:alert(1))';
    const { container } = await show("hostil.md", blobOf(hostile));
    expect(container.querySelector("script, iframe, img, a")).toBeNull();
    expect(container.textContent).toContain("<script>");
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it("hands a source file to the editor with its language, and shows what it reads while the editor loads", async () => {
    fetchProjectFile.mockResolvedValue(blobOf("class A {}"));
    render(<FileViewer projectId="p1" file={{ root: "main", path: "src/A.cs" }} />);
    await flush();
    expect(screen.queryByText("Cargando el editor…") ?? screen.getByTestId("editor")).toBeTruthy();
    await flush();
    const editor = screen.getByTestId("editor");
    expect(editor.textContent).toBe("class A {}");
    expect(editor.getAttribute("data-language")).toBe("csharp");
    expect(editor.getAttribute("aria-label")).toBe("Código de A.cs");
  });

  it("does not start the editor for Markdown, text or an empty source file", async () => {
    const markdown = await show("plan.md", blobOf("# Plan"));
    expect(screen.queryByTestId("editor")).toBeNull();
    markdown.unmount();
    const text = await show("notas.txt", blobOf("hola"));
    expect(screen.queryByTestId("editor")).toBeNull();
    text.unmount();
    await show("vacio.cs", blobOf("  \n"));
    expect(screen.queryByTestId("editor")).toBeNull();
    expect(screen.getByText("Archivo vacío.")).toBeTruthy();
  });

  it("shows a text file as it is", async () => {
    const { container } = await show("notas.txt", blobOf("# no es markdown\n  dos espacios"));
    expect(container.querySelector("pre")?.textContent).toBe("# no es markdown\n  dos espacios");
    expect(container.querySelector("h1")).toBeNull();
  });

  it("says an empty file is empty", async () => {
    await show("vacio.md", blobOf(""));
    expect(screen.getByText("Archivo vacío.")).toBeTruthy();
  });

  it("shows a picture and a PDF from an address of its own, and lets go of it when it goes", async () => {
    const view = await show("dibujo.png", blobOf("x", "image/png"));
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("blob:fake");
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:fake");
    const pdf = await show("guia.pdf", blobOf("%PDF-", "application/pdf"));
    expect(pdf.container.querySelector("iframe")?.getAttribute("src")).toBe("blob:fake");
  });

  it("tells why a file could not be read, with the reason's own words", async () => {
    await show("grande.md", new HttpError("pesa", 413));
    expect(screen.getByRole("alert").textContent).toContain("demasiado grande");
  });

  it("says a file that is gone, and reads again on Reintentar", async () => {
    fetchProjectFile.mockRejectedValueOnce(new HttpError("no", 404)).mockResolvedValueOnce(blobOf("# de vuelta"));
    render(<FileViewer projectId="p1" file={{ root: "main", path: "a.md" }} />);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("El archivo ya no está");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await flush();
    expect(screen.getByText("de vuelta")).toBeTruthy();
  });

  it("does not even ask for a type it cannot show", async () => {
    await show("programa.exe", blobOf("MZ"));
    expect(fetchProjectFile).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("no se puede mostrar");
  });

  it("ignores an answer that arrives after another file was opened", async () => {
    let late: (blob: Blob) => void = () => undefined;
    fetchProjectFile.mockReturnValueOnce(new Promise<Blob>(resolve => { late = resolve; }));
    const view = render(<FileViewer projectId="p1" file={{ root: "main", path: "viejo.md" }} />);
    fetchProjectFile.mockResolvedValueOnce(blobOf("# nuevo"));
    view.rerender(<FileViewer projectId="p1" file={{ root: "main", path: "nuevo.md" }} />);
    await flush();
    late(blobOf("# viejo"));
    await flush();
    expect(view.container.querySelector("h1")?.textContent).toBe("nuevo");
  });
});
