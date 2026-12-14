import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./filesApi", () => ({ fetchTouchedFiles: vi.fn(), fetchProjectFile: vi.fn() }));

import { flush } from "../history/testing";
import { FilesTab } from "./FilesTab";
import * as api from "./filesApi";
import type { TouchedFile } from "./filesApi";

const fetchTouchedFiles = vi.mocked(api.fetchTouchedFiles);

const file = (path: string, change: TouchedFile["change"], over: Partial<TouchedFile> = {}): TouchedFile =>
  ({ root: "main", path, change, exists: true, viewable: true, ...over });

beforeEach(() => { vi.useFakeTimers(); fetchTouchedFiles.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

async function open(onOpen = vi.fn()) {
  render(<FilesTab projectId="p1" session="s1" onOpen={onOpen} />);
  await flush();
  return onOpen;
}

describe("FilesTab", () => {
  it("lists what the session touched, each with what was done to it and its path", async () => {
    fetchTouchedFiles.mockResolvedValue([file("docs/plan.md", "created"), file("src/a.md", "edited"), file("README.md", "read")]);
    await open();
    expect(screen.getByText("Creado")).toBeTruthy();
    expect(screen.getByText("Editado")).toBeTruthy();
    expect(screen.getByText("Leído")).toBeTruthy();
    expect(screen.getByText("plan.md")).toBeTruthy();
    expect(screen.getByText("docs/")).toBeTruthy();
    expect(fetchTouchedFiles).toHaveBeenCalledWith("p1", "s1");
  });

  it("opens the file of a row that is still there", async () => {
    fetchTouchedFiles.mockResolvedValue([file("docs/plan.md", "edited")]);
    const onOpen = await open();
    fireEvent.click(screen.getByRole("button", { name: "Editado: docs/plan.md" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ root: "main", path: "docs/plan.md" }));
  });

  it("explains a file that is gone instead of opening it", async () => {
    fetchTouchedFiles.mockResolvedValue([file("viejo.md", "read", { exists: false })]);
    const onOpen = await open();
    fireEvent.click(screen.getByRole("button", { name: "Leído: viejo.md (ya no está)" }));
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("El archivo ya no está");
  });

  it("says so when the session touched nothing", async () => {
    fetchTouchedFiles.mockResolvedValue([]);
    await open();
    expect(screen.getByText("Esta sesión todavía no ha tocado archivos.")).toBeTruthy();
  });

  it("says it is reading, and a failure has its words and a way to try again", async () => {
    fetchTouchedFiles.mockReturnValueOnce(new Promise(() => undefined));
    render(<FilesTab projectId="p1" session="s1" onOpen={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("Leyendo los archivos");
  });

  it("shows a failed read and reads again on Reintentar", async () => {
    fetchTouchedFiles.mockRejectedValueOnce(new Error("sin conexión")).mockResolvedValueOnce([file("a.md", "read")]);
    await open();
    expect(screen.getByRole("alert").textContent).toContain("No pude leer los archivos: sin conexión");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await flush();
    expect(screen.getByText("a.md")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads again from the refresh button", async () => {
    fetchTouchedFiles.mockResolvedValue([]);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Actualizar la lista de archivos" }));
    await act(async () => { await flush(); });
    expect(fetchTouchedFiles).toHaveBeenCalledTimes(2);
  });
});
