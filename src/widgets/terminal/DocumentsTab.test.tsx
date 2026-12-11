import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
});
vi.mock("../sources/api", () => ({
  fetchSources: vi.fn(), fetchProject: vi.fn(), uploadSource: vi.fn(), addDocumentsFolder: vi.fn(),
}));
const drops = vi.hoisted(() => ({
  registered: [] as { key: string; element: HTMLElement; onDrop: (paths: string[]) => void }[],
  stop: vi.fn(),
}));
const readDroppedFile = vi.hoisted(() => vi.fn());
vi.mock("./dropTarget", () => ({
  registerDropTarget: (key: string, element: HTMLElement, onDrop: (paths: string[]) => void) => {
    drops.registered.push({ key, element, onDrop });
    return drops.stop;
  },
}));
vi.mock("../sources/desktopFiles", () => ({ readDroppedFile }));
vi.mock("./documents", async importOriginal => {
  const real = await importOriginal<typeof import("./documents")>();
  return { ...real, linkDocument: vi.fn(), unlinkDocument: vi.fn() };
});

import { HttpError } from "../../lib/api/client";
import type { ProjectRoot } from "../../lib/types/project";
import * as history from "../history/api";
import { entity } from "../history/fixtures";
import { advance, emitChange, flush } from "../history/testing";
import * as sources from "../sources/api";
import { DocumentsTab } from "./DocumentsTab";
import * as documents from "./documents";

const fetchConnections = vi.mocked(history.fetchConnections);
const fetchSources = vi.mocked(sources.fetchSources);
const fetchProject = vi.mocked(sources.fetchProject);
const uploadSource = vi.mocked(sources.uploadSource);
const addDocumentsFolder = vi.mocked(sources.addDocumentsFolder);
const linkDocument = vi.mocked(documents.linkDocument);
const unlinkDocument = vi.mocked(documents.unlinkDocument);

const CHAT = "entity:chat";
const acta = entity("acta", "Acta del comité", "2026-12-10T15:00:00Z", { kind: "source", subtype: "meeting" });
const correo = entity("correo", "Correo del cliente", "2026-12-09T15:00:00Z", { kind: "source", subtype: "email" });
const other = entity("otra", "Sesión de otro día", "2026-12-06T15:00:00Z", { kind: "source", subtype: "conversation" });

function connection(relation: string, other: typeof acta) {
  return { relation, direction: "incoming" as const, confirmation: "confirmed", ref: other.id, other, commit: null };
}

function answer(...connections: ReturnType<typeof connection>[]) {
  return { entity: entity("chat", "Sesión", null, { kind: "source", subtype: "conversation" }), connections, truncated: false };
}

const documentsRoot: ProjectRoot = { id: "reuniones", path: "C:/reuniones", label: "Reuniones", role: "documents", index_documents: false, exclude: [] };
const serveFolders = (roots: ProjectRoot[]) =>
  fetchProject.mockResolvedValue({ id: "p1", user_id: "u", name: "Albi", color: "#fff", roots, created_at: "", updated_at: "" });
const file = (name: string, content = "# Acta\nAcordamos algo") => new File([content], name, { type: "text/plain" });
const fileInput = () => document.querySelector<HTMLInputElement>("input[type=file]") as HTMLInputElement;
const pick = async (...files: File[]) => {
  fireEvent.change(fileInput(), { target: { files } });
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers();
  drops.registered.length = 0;
  drops.stop.mockReset();
  readDroppedFile.mockReset();
  serveFolders([documentsRoot]);
  uploadSource.mockReset().mockResolvedValue({ entity: correo, file: { root: "reuniones", name: "nuevo.md", bytes: 10, hash: "h" } });
  addDocumentsFolder.mockReset().mockResolvedValue(undefined);
  fetchConnections.mockReset().mockResolvedValue(answer(connection("used_in", acta)));
  fetchSources.mockReset().mockResolvedValue({
    sources: [acta, correo, other].map(e => ({ entity: e, derived: 0 })), max_bytes: 2_000_000,
  });
  linkDocument.mockReset().mockResolvedValue({ created: true });
  unlinkDocument.mockReset().mockResolvedValue(undefined);
});

async function show() {
  render(<DocumentsTab projectId="p1" conversationId={CHAT} />);
  await flush();
}

function retakeOf(typed = true) {
  return { send: vi.fn(), sendDocument: vi.fn().mockReturnValue(typed), beginDrag: vi.fn() };
}

describe("the documents of a conversation", () => {
  it("lists what was used in it and nothing else that points to it", async () => {
    fetchConnections.mockResolvedValue(answer(connection("used_in", acta), connection("came_from", correo)));
    await show();
    expect(fetchConnections).toHaveBeenCalledWith(CHAT, false, "used_in");
    screen.getByText("Acta del comité");
    expect(screen.queryByText("Correo del cliente")).toBeNull();
    screen.getByText(/Reunión · /);
    vi.useRealTimers();
  });

  it("dates a document by the day it was saved when it has no date of its own", async () => {
    const undated = entity("sinfecha", "Acta sin fecha", null, { kind: "source", subtype: "meeting", created_at: "2026-12-10T15:00:00Z" });
    fetchConnections.mockResolvedValue(answer(connection("used_in", undated)));
    await show();
    expect(screen.getByText(/Reunión · /).textContent).toBe("Reunión · jue 10 dic");
    vi.useRealTimers();
  });

  it("invites to add one when there is none", async () => {
    fetchConnections.mockResolvedValue(answer());
    await show();
    screen.getByText(/aún no tiene documentos/);
    vi.useRealTimers();
  });

  it("offers the sources that are neither here already nor a conversation, and links the one picked", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Añadir de las fuentes" }));
    await flush();
    screen.getByRole("button", { name: "Añadir Correo del cliente a esta conversación" });
    expect(screen.queryByRole("button", { name: /Añadir Acta del comité/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Añadir Sesión de otro día/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Añadir Correo del cliente a esta conversación" }));
    await flush();
    expect(linkDocument).toHaveBeenCalledWith(correo.id, CHAT);
    vi.useRealTimers();
  });

  it("narrows the sources by what is typed and says so when none matches", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Añadir de las fuentes" }));
    await flush();
    fireEvent.change(screen.getByLabelText("Buscar en las fuentes"), { target: { value: "zzz" } });
    screen.getByText("Ninguna fuente coincide con esa búsqueda.");
    fireEvent.change(screen.getByLabelText("Buscar en las fuentes"), { target: { value: "CORREO" } });
    screen.getByRole("button", { name: /Añadir Correo del cliente/ });
    vi.useRealTimers();
  });

  it("points to the Sources widget when the project has nothing to add", async () => {
    fetchSources.mockResolvedValue({ sources: [], max_bytes: 2_000_000 });
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Añadir de las fuentes" }));
    await flush();
    screen.getByText(/Sube archivos en el widget Fuentes/);
    vi.useRealTimers();
  });

  it("takes a document away from the conversation without deleting it", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Quitar Acta del comité de esta conversación" }));
    await flush();
    expect(unlinkDocument).toHaveBeenCalledWith(acta.id, CHAT);
    vi.useRealTimers();
  });

  it("reads the list again as soon as it changes it, without waiting for the memory to say so", async () => {
    await show();
    expect(fetchConnections).toHaveBeenCalledTimes(1);
    fetchConnections.mockResolvedValue(answer());
    fireEvent.click(screen.getByRole("button", { name: "Quitar Acta del comité de esta conversación" }));
    await flush();
    expect(fetchConnections).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Acta del comité")).toBeNull();
    vi.useRealTimers();
  });

  it("shows a document another window linked once the memory says it changed", async () => {
    fetchConnections.mockResolvedValue(answer());
    await show();
    expect(screen.queryByText("Acta del comité")).toBeNull();
    fetchConnections.mockResolvedValue(answer(connection("used_in", acta)));
    emitChange("memory");
    await advance(1000);
    screen.getByText("Acta del comité");
    vi.useRealTimers();
  });

  it("does not read it again when the change was refused", async () => {
    unlinkDocument.mockRejectedValue(new Error("no se pudo"));
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Quitar Acta del comité de esta conversación" }));
    await flush();
    expect(fetchConnections).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("tells when the server refuses the link", async () => {
    linkDocument.mockRejectedValue(new Error("el documento y la conversación son de proyectos distintos"));
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Añadir de las fuentes" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Añadir Correo del cliente/ }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("proyectos distintos");
    vi.useRealTimers();
  });

  it("saves a dropped or picked file as a source and links it to the conversation", async () => {
    await show();
    const doc = file("nuevo.md");
    await pick(doc);
    expect(uploadSource).toHaveBeenCalledWith("p1", "reuniones", doc, "meeting");
    expect(linkDocument).toHaveBeenCalledWith(correo.id, CHAT);
    expect(screen.getByRole("status").textContent).toContain("Añadido 1 documento a esta conversación.");
    vi.useRealTimers();
  });

  it("says which folder the dropped files are copied into", async () => {
    await show();
    expect(screen.getByTitle("C:/reuniones").textContent).toBe("C:/reuniones");
    vi.useRealTimers();
  });

  it("links the source that already holds the same text instead of refusing it", async () => {
    uploadSource.mockRejectedValue(new HttpError("ese texto ya es una fuente de este proyecto", 409, { existing: correo }));
    await show();
    await pick(file("repetido.md"));
    expect(linkDocument).toHaveBeenCalledWith(correo.id, CHAT);
    expect(screen.getByRole("status").textContent).toContain("Añadido 1 documento");
    vi.useRealTimers();
  });

  it("does not link anything when the file could not be saved, and says why", async () => {
    uploadSource.mockRejectedValue(new HttpError("no se pudo guardar", 500));
    await show();
    await pick(file("malo.md"));
    expect(linkDocument).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("malo.md: no se pudo guardar");
    vi.useRealTimers();
  });

  it("says when a saved file could not be linked", async () => {
    linkDocument.mockRejectedValue(new Error("el documento y la conversación son de proyectos distintos"));
    await show();
    await pick(file("nuevo.md"));
    expect(screen.getByRole("alert").textContent).toContain("proyectos distintos");
    vi.useRealTimers();
  });

  it("asks for a documents folder right here when the project has none, and then offers the zone", async () => {
    serveFolders([]);
    await show();
    expect(document.querySelector(".sw-drop")).toBeNull();
    fireEvent.change(screen.getByLabelText("Ruta de la carpeta"), { target: { value: "C:/reuniones" } });
    serveFolders([documentsRoot]);
    fireEvent.click(screen.getByRole("button", { name: "Añadir carpeta" }));
    await flush();
    expect(addDocumentsFolder).toHaveBeenCalledWith("p1", "C:/reuniones");
    expect(document.querySelector(".sw-drop")).not.toBeNull();
    vi.useRealTimers();
  });

  it("takes the paths the desktop app hands over, reads them and links the files", async () => {
    const doc = file("escritorio.md");
    readDroppedFile.mockResolvedValue(doc);
    await show();
    expect(drops.registered.map(d => d.key)).toEqual([`documents:${CHAT}`]);
    expect(drops.registered[0].element.getAttribute("data-drop-key")).toBe(`documents:${CHAT}`);
    drops.registered[0].onDrop(["C:/acta/escritorio.md"]);
    await flush();
    expect(readDroppedFile).toHaveBeenCalledWith("C:/acta/escritorio.md");
    expect(uploadSource).toHaveBeenCalledWith("p1", "reuniones", doc, "meeting");
    expect(linkDocument).toHaveBeenCalledWith(correo.id, CHAT);
    vi.useRealTimers();
  });

  describe("asking Claude to read one", () => {
    async function showWith(retake: ReturnType<typeof retakeOf> | undefined) {
      render(<DocumentsTab projectId="p1" conversationId={CHAT} retake={retake} />);
      await flush();
    }

    it("types the pointer at the terminal with a button and says Enter is what sends it", async () => {
      const retake = retakeOf();
      await showWith(retake);
      fireEvent.click(screen.getByRole("button", { name: "Pedir a Claude que lea Acta del comité" }));
      expect(retake.sendDocument).toHaveBeenCalledWith(expect.objectContaining({ id: acta.id }));
      expect(retake.send).not.toHaveBeenCalled();
      expect(screen.getByRole("status").textContent).toContain("Pulsa Enter para que Claude lo lea");
      vi.useRealTimers();
    });

    it("says so when the terminal is not connected", async () => {
      await showWith(retakeOf(false));
      fireEvent.click(screen.getByRole("button", { name: "Pedir a Claude que lea Acta del comité" }));
      expect(screen.getByRole("alert").textContent).toContain("no está conectada");
      vi.useRealTimers();
    });

    it("starts a drag on a press of the row, and dropping on the terminal does the same as the button", async () => {
      const retake = retakeOf();
      await showWith(retake);
      fireEvent.pointerDown(screen.getByText("Acta del comité"), { button: 0 });
      expect(retake.beginDrag).toHaveBeenCalledTimes(1);
      const [dragged, , onDrop] = retake.beginDrag.mock.calls[0];
      expect(dragged.id).toBe(acta.id);
      onDrop();
      expect(retake.sendDocument).toHaveBeenCalledWith(expect.objectContaining({ id: acta.id }));
      vi.useRealTimers();
    });

    it("offers neither without a terminal to type at", async () => {
      await showWith(undefined);
      expect(screen.queryByRole("button", { name: /Pedir a Claude/ })).toBeNull();
      fireEvent.pointerDown(screen.getByText("Acta del comité"), { button: 0 });
      screen.getByRole("button", { name: "Quitar Acta del comité de esta conversación" });
      vi.useRealTimers();
    });

    it("clears the note by itself after a while", async () => {
      await showWith(retakeOf());
      fireEvent.click(screen.getByRole("button", { name: "Pedir a Claude que lea Acta del comité" }));
      screen.getByRole("status");
      await advance(7000);
      expect(screen.queryByRole("status")).toBeNull();
      vi.useRealTimers();
    });
  });
});
