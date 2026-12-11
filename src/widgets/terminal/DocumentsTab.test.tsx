import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
});
vi.mock("../sources/api", () => ({ fetchSources: vi.fn() }));
vi.mock("./documents", async importOriginal => {
  const real = await importOriginal<typeof import("./documents")>();
  return { ...real, linkDocument: vi.fn(), unlinkDocument: vi.fn() };
});

import * as history from "../history/api";
import { entity } from "../history/fixtures";
import { flush } from "../history/testing";
import * as sources from "../sources/api";
import { DocumentsTab } from "./DocumentsTab";
import * as documents from "./documents";

const fetchConnections = vi.mocked(history.fetchConnections);
const fetchSources = vi.mocked(sources.fetchSources);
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

beforeEach(() => {
  vi.useFakeTimers();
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

describe("the documents of a conversation", () => {
  it("lists what was used in it and nothing else that points to it", async () => {
    fetchConnections.mockResolvedValue(answer(connection("used_in", acta), connection("came_from", correo)));
    await show();
    expect(fetchConnections).toHaveBeenCalledWith(CHAT, false);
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
});
