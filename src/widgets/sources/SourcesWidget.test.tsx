// The whole widget: the list with what came out of each source, copying files in (picked or dropped), the
// folder a project needs first, and handing a source to Claude. The network, the canvas store and the
// terminals are mocks.

import { StrictMode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({ id: "p1" as string | null }));
const terminals = vi.hoisted(() => ({ list: [] as { id: string; label: string }[] }));
const typeInTerminal = vi.hoisted(() => vi.fn());
vi.mock("../../canvas/layout/store", () => ({ useDesktopProjectId: () => project.id }));
const drops = vi.hoisted(() => ({
  registered: [] as { key: string; element: HTMLElement; onDrop: (paths: string[]) => void }[],
  stop: vi.fn(),
}));
const readDroppedFile = vi.hoisted(() => vi.fn());
vi.mock("../terminal/dropTarget", () => ({
  registerDropTarget: (key: string, element: HTMLElement, onDrop: (paths: string[]) => void) => {
    drops.registered.push({ key, element, onDrop });
    return drops.stop;
  },
}));
vi.mock("./desktopFiles", () => ({ readDroppedFile }));
vi.mock("../terminal/useRetakeTargets", () => ({ useRetakeTargets: () => terminals.list }));
vi.mock("../terminal/terminalTypers", () => ({ typeInTerminal }));
vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn(), fetchDetail: vi.fn(), fetchContent: vi.fn() };
});
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchSources: vi.fn(), fetchProject: vi.fn(), uploadSource: vi.fn(), addDocumentsFolder: vi.fn() };
});

import { HttpError } from "../../lib/api/client";
import * as api from "./api";
import * as historyApi from "../history/api";
import type { ProjectRoot } from "../../lib/types/project";
import { detail, entity } from "../history/fixtures";
import { advance, emitChange, flush } from "../history/testing";
import { SourcesWidget } from "./SourcesWidget";

const fetchSources = vi.mocked(api.fetchSources);
const fetchProject = vi.mocked(api.fetchProject);
const uploadSource = vi.mocked(api.uploadSource);
const addDocumentsFolder = vi.mocked(api.addDocumentsFolder);

const MAX_BYTES = 2 * 1024 * 1024;
const root = (id: string, role: ProjectRoot["role"], label = id): ProjectRoot => ({ id, path: `C:/${id}`, label, role, index_documents: false, exclude: [] });
const source = (id: string, title: string, over = {}) => entity(id, title, null, { kind: "source", subtype: "meeting", created_at: "2026-12-10T15:00:00+00:00", ...over });

function serve(roots: ProjectRoot[], sources: { entity: ReturnType<typeof entity>; derived: number }[]) {
  fetchProject.mockResolvedValue({ id: "p1", user_id: "u", name: "Albi", color: "#fff", roots, created_at: "", updated_at: "" });
  fetchSources.mockResolvedValue({ sources, max_bytes: MAX_BYTES });
}

const mount = () => render(<SourcesWidget id="w1" config={{}} />);
const rows = () => [...document.querySelectorAll(".sw-row")];
const fileInput = () => document.querySelector<HTMLInputElement>("input[type=file]") as HTMLInputElement;
const file = (name: string, content = "# Acta\nAcordamos algo") => new File([content], name, { type: "text/plain" });
const pick = async (...files: File[]) => {
  fireEvent.change(fileInput(), { target: { files } });
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers();
  project.id = "p1";
  terminals.list = [];
  typeInTerminal.mockReset();
  drops.registered.length = 0;
  drops.stop.mockReset();
  readDroppedFile.mockReset();
  fetchSources.mockReset();
  fetchProject.mockReset();
  uploadSource.mockReset();
  addDocumentsFolder.mockReset();
  vi.mocked(historyApi.fetchConnections).mockResolvedValue({ entity: source("a", "Reunión con Albi"), connections: [], truncated: false });
  vi.mocked(historyApi.fetchDetail).mockResolvedValue(detail());
  serve([root("main", "primary"), root("reuniones", "documents", "Reuniones")], [
    { entity: source("a", "Reunión con Albi"), derived: 0 },
    { entity: source("b", "Planificación semanal", { subtype: "document" }), derived: 3 },
  ]);
  uploadSource.mockResolvedValue({ entity: source("n", "Nueva"), file: { root: "reuniones", name: "n.md", bytes: 5, hash: "h" } });
});
afterEach(() => vi.useRealTimers());

describe("the list", () => {
  it("asks for a project when the desktop has none", async () => {
    project.id = null;
    mount();
    await flush();
    screen.getByText(/Las fuentes son de un proyecto/);
    expect(fetchSources).not.toHaveBeenCalled();
  });

  it("lists each source with what it is and whether anything came out of it", async () => {
    mount();
    await flush();
    expect(rows()).toHaveLength(2);
    expect(rows()[0].textContent).toContain("Reunión con Albi");
    expect(rows()[0].textContent).toContain("Sin analizar");
    expect(rows()[1].textContent).toContain("Documento");
    expect(rows()[1].textContent).toContain("3 elementos");
    expect(document.querySelector(".cv-count")?.textContent).toBe("2");
  });

  it("says there is nothing yet, not that it failed", async () => {
    serve([root("reuniones", "documents")], []);
    mount();
    await flush();
    screen.getByText(/Todavía no hay fuentes/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why the sources could not be read", async () => {
    fetchSources.mockRejectedValue(new Error("sin conexión"));
    mount();
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("sin conexión");
  });

  it("reads the list again, shortly after the memory changes", async () => {
    mount();
    await flush();
    expect(fetchSources).toHaveBeenCalledTimes(1);
    emitChange("memory");
    emitChange("memory");
    await advance(900);
    expect(fetchSources).toHaveBeenCalledTimes(2);
    emitChange("people");
    await advance(900);
    expect(fetchSources).toHaveBeenCalledTimes(2);
  });

  it("opens a source in the modal, without the History-only buttons", async () => {
    mount();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Reunión con Albi/ }));
    await flush();
    screen.getByRole("dialog");
    expect(screen.queryByRole("button", { name: /Resaltar hilo/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ver relaciones/ })).toBeNull();
  });
});

describe("deleting a source", () => {
  it("takes it off the list at once, and brings it back with Deshacer", async () => {
    mount();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Reunión con Albi/ }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Eliminar/ }));
    await flush();
    expect(rows()).toHaveLength(1);
    expect(document.querySelector(".cv-count")?.textContent).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await flush();
    expect(rows()).toHaveLength(2);
  });
});

describe("the folder", () => {
  it("asks for one first when the project has none, and never offers the code folder", async () => {
    serve([root("main", "primary")], []);
    mount();
    await flush();
    screen.getByText(/no tiene una carpeta de documentos/);
    expect(screen.queryByRole("button", { name: /Suelta aquí/ })).toBeNull();
  });

  it("adds the folder typed in, and then offers to add files", async () => {
    serve([root("main", "primary")], []);
    addDocumentsFolder.mockImplementation(async () => { serve([root("main", "primary"), root("reuniones", "documents", "Reuniones")], []); });
    mount();
    await flush();
    fireEvent.change(screen.getByLabelText("Ruta de la carpeta"), { target: { value: " C:/reuniones " } });
    fireEvent.click(screen.getByRole("button", { name: "Añadir carpeta" }));
    await flush();
    expect(addDocumentsFolder).toHaveBeenCalledWith("p1", "C:/reuniones");
    screen.getByRole("button", { name: /Suelta aquí/ });
  });

  it("says why a folder was refused", async () => {
    serve([root("main", "primary")], []);
    addDocumentsFolder.mockRejectedValue(new Error("la carpeta no existe"));
    mount();
    await flush();
    fireEvent.change(screen.getByLabelText("Ruta de la carpeta"), { target: { value: "C:/nada" } });
    fireEvent.click(screen.getByRole("button", { name: "Añadir carpeta" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("la carpeta no existe");
  });

  it("says where the copies go, and follows the folder that is chosen", async () => {
    serve([root("main", "primary"), root("a", "documents", "Reuniones"), root("b", "documents", "Clientes")], []);
    mount();
    await flush();
    expect(screen.getByTitle("C:/a").textContent).toBe("C:/a");
    fireEvent.change(screen.getByLabelText("Carpeta"), { target: { value: "b" } });
    expect(screen.getByTitle("C:/b").textContent).toBe("C:/b");
    expect(screen.queryByTitle("C:/a")).toBeNull();
  });

  it("lets the person choose among several documents folders", async () => {
    serve([root("main", "primary"), root("a", "documents", "Reuniones"), root("b", "documents", "Clientes")], []);
    mount();
    await flush();
    fireEvent.change(screen.getByLabelText("Carpeta"), { target: { value: "b" } });
    await pick(file("acta.md"));
    expect(uploadSource).toHaveBeenCalledWith("p1", "b", expect.any(File), "meeting");
  });
});

describe("adding files", () => {
  it("copies a picked file into the folder, as the kind chosen, and reads the list again", async () => {
    mount();
    await flush();
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "email" } });
    await pick(file("acta.md"));
    expect(uploadSource).toHaveBeenCalledWith("p1", "reuniones", expect.any(File), "email");
    screen.getByText("Guardada 1 fuente.");
    expect(fetchSources).toHaveBeenCalledTimes(2);
  });

  it("finishes a copy under React's development double mount too", async () => {
    render(<StrictMode><SourcesWidget id="w1" config={{}} /></StrictMode>);
    await flush();
    await pick(file("acta.md"));
    screen.getByText("Guardada 1 fuente.");
    expect(screen.queryByRole("button", { name: "Guardando…" })).toBeNull();
  });

  it("takes a file dropped on the zone and marks it while it is over", async () => {
    mount();
    await flush();
    const zone = screen.getByRole("button", { name: /Suelta aquí/ });
    const dataTransfer = { types: ["Files"], files: [file("acta.txt")], dropEffect: "none" };
    fireEvent.dragOver(zone, { dataTransfer });
    expect(zone.className).toContain("sw-drop--over");
    expect(dataTransfer.dropEffect).toBe("copy");
    fireEvent.drop(zone, { dataTransfer });
    await flush();
    expect(zone.className).not.toContain("sw-drop--over");
    expect(uploadSource).toHaveBeenCalledTimes(1);
  });

  it("ignores a drag that carries no files", async () => {
    mount();
    await flush();
    const zone = screen.getByRole("button", { name: /Suelta aquí/ });
    fireEvent.dragOver(zone, { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(zone.className).not.toContain("sw-drop--over");
    fireEvent.drop(zone, { dataTransfer: { types: ["text/plain"], files: [] } });
    await flush();
    expect(uploadSource).not.toHaveBeenCalled();
  });

  it("refuses at once a file that is not text or is empty, without asking the server", async () => {
    mount();
    await flush();
    await pick(file("informe.docx"), file("vacio.md", ""));
    expect(uploadSource).not.toHaveBeenCalled();
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert).toContain("informe.docx: solo se aceptan archivos");
    expect(alert).toContain("vacio.md: el archivo está vacío");
  });

  it("refuses a file larger than the server takes", async () => {
    mount();
    await flush();
    const big = file("grande.md");
    Object.defineProperty(big, "size", { value: MAX_BYTES + 1 });
    await pick(big);
    expect(uploadSource).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("pesa más de 2 MB");
  });

  it("tells which files were saved and which were not, and why", async () => {
    uploadSource.mockResolvedValueOnce({ entity: source("n", "x"), file: { root: "reuniones", name: "uno.md", bytes: 1, hash: "h" } });
    uploadSource.mockRejectedValueOnce(new Error("ese texto ya es una fuente de este proyecto"));
    mount();
    await flush();
    await pick(file("uno.md"), file("dos.md"));
    expect(screen.getByRole("alert").textContent).toContain("Guardada 1 fuente.");
    expect(screen.getByRole("alert").textContent).toContain("dos.md: ese texto ya es una fuente de este proyecto");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a text that is already a source as a refusal here: it is only the documents tab that links it", async () => {
    const existing = source("e", "Ya estaba");
    uploadSource.mockRejectedValueOnce(new HttpError("ese texto ya es una fuente de este proyecto", 409, { existing }));
    mount();
    await flush();
    await pick(file("repetido.md"));
    expect(screen.getByRole("alert").textContent).toContain("repetido.md: ese texto ya es una fuente de este proyecto");
    expect(screen.queryByText(/Guardada/)).toBeNull();
  });

  it("takes only a few files at once and says so", async () => {
    mount();
    await flush();
    await pick(...Array.from({ length: 12 }, (_, i) => file(`acta-${i}.md`)));
    expect(uploadSource).toHaveBeenCalledTimes(10);
    expect(screen.getByRole("alert").textContent).toContain("2 archivos más: se toman 10 cada vez");
  });

  it("does not start a second copy while one is going", async () => {
    let finish: () => void = () => {};
    uploadSource.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ entity: source("n", "x"), file: { root: "r", name: "n.md", bytes: 1, hash: "h" } }); }));
    mount();
    await flush();
    await pick(file("uno.md"));
    expect(screen.getByRole("button", { name: "Guardando…" }).hasAttribute("disabled")).toBe(true);
    await pick(file("dos.md"));
    expect(uploadSource).toHaveBeenCalledTimes(1);
    finish();
    await flush();
    screen.getByText("Guardada 1 fuente.");
  });
});

describe("files dropped on the desktop app", () => {
  const dropOnWindow = async (...paths: string[]) => {
    drops.registered[drops.registered.length - 1].onDrop(paths);
    await flush();
  };

  it("makes the zone take drops once there is a folder, and gives it up when it goes", async () => {
    const { unmount } = mount();
    await flush();
    expect(drops.registered).toHaveLength(1);
    expect(drops.registered[0].key).toBe("sources:w1");
    expect(drops.registered[0].element).toBe(screen.getByRole("button", { name: /Suelta aquí/ }));
    expect(drops.registered[0].element.getAttribute("data-drop-key")).toBe("sources:w1");
    unmount();
    expect(drops.stop).toHaveBeenCalledTimes(1);
  });

  it("takes no drops while the project has no documents folder", async () => {
    serve([root("main", "primary")], []);
    mount();
    await flush();
    expect(drops.registered).toHaveLength(0);
  });

  it("reads each dropped path with the app and copies the files like picked ones", async () => {
    readDroppedFile.mockImplementation(async (path: string) => file(path.split("\\").pop() ?? path));
    mount();
    await flush();
    await dropOnWindow("C:\\Reuniones\\uno.md", "C:\\Reuniones\\dos.txt");
    expect(readDroppedFile.mock.calls.map(c => c[0])).toEqual(["C:\\Reuniones\\uno.md", "C:\\Reuniones\\dos.txt"]);
    expect(uploadSource.mock.calls.map(c => (c[2] as File).name)).toEqual(["uno.md", "dos.txt"]);
    screen.getByText("Guardadas 2 fuentes.");
  });

  it("tells a path the app would not read, and still copies the others", async () => {
    readDroppedFile.mockImplementation(async (path: string) => {
      if (path.endsWith("informe.docx")) throw "solo se aceptan archivos .md, .markdown y .txt";
      return file("acta.md");
    });
    mount();
    await flush();
    await dropOnWindow("C:\\x\\informe.docx", "C:\\x\\acta.md");
    expect(uploadSource).toHaveBeenCalledTimes(1);
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("informe.docx: solo se aceptan archivos .md, .markdown y .txt");
    expect(text).toContain("Guardada 1 fuente.");
  });

  it("tells it when none could be read, without asking the server for anything", async () => {
    readDroppedFile.mockRejectedValue(new Error("no pude leer el archivo"));
    mount();
    await flush();
    await dropOnWindow("C:\\x\\a.md");
    expect(uploadSource).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("a.md: no pude leer el archivo");
    expect(screen.queryByRole("button", { name: "Guardando…" })).toBeNull();
  });

  it("takes only a few paths at once and says so", async () => {
    readDroppedFile.mockImplementation(async (path: string) => file(path));
    mount();
    await flush();
    await dropOnWindow(...Array.from({ length: 12 }, (_, i) => `C:\\x\\acta-${i}.md`));
    expect(readDroppedFile).toHaveBeenCalledTimes(10);
    expect(uploadSource).toHaveBeenCalledTimes(10);
    expect(screen.getByRole("alert").textContent).toContain("2 archivos más: se toman 10 cada vez");
  });
});

describe("analysing with Claude", () => {
  it("is not offered while there is no terminal of the project", async () => {
    mount();
    await flush();
    expect(screen.getAllByRole("button", { name: "Analizar" })[0].hasAttribute("disabled")).toBe(true);
  });

  it("types the request at the only terminal and says to press Enter", async () => {
    terminals.list = [{ id: "t1", label: "Terminal" }];
    typeInTerminal.mockReturnValue(true);
    mount();
    await flush();
    fireEvent.click(screen.getAllByRole("button", { name: "Analizar" })[0]);
    expect(typeInTerminal).toHaveBeenCalledWith("t1", expect.stringContaining("entity:a"));
    expect(typeInTerminal.mock.calls[0][1]).toContain("Analiza esta fuente de Elodyne");
    expect(typeInTerminal.mock.calls[0][1]).not.toContain("Reunión con Albi");
    screen.getByText(/Pulsa Enter para que Claude analice la fuente/);
  });

  it("says when the terminal is not connected", async () => {
    terminals.list = [{ id: "t1", label: "Terminal" }];
    typeInTerminal.mockReturnValue(false);
    mount();
    await flush();
    fireEvent.click(screen.getAllByRole("button", { name: "Analizar" })[0]);
    screen.getByText(/La terminal no está conectada/);
  });

  it("asks which terminal when there are several", async () => {
    terminals.list = [{ id: "t1", label: "Terminal 1" }, { id: "t2", label: "Terminal 2" }];
    typeInTerminal.mockReturnValue(true);
    mount();
    await flush();
    fireEvent.click(screen.getAllByRole("button", { name: "Analizar" })[0]);
    expect(typeInTerminal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Terminal 2" }));
    expect(typeInTerminal).toHaveBeenCalledWith("t2", expect.any(String));
  });
});

describe("changing project", () => {
  it("starts clean: the folders and the sources are the new project's", async () => {
    mount();
    await flush();
    expect(fetchProject).toHaveBeenLastCalledWith("p1");
    project.id = "p2";
    const { unmount } = mount();
    await flush();
    expect(fetchSources).toHaveBeenLastCalledWith("p2");
    unmount();
  });
});
