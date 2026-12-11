import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { FolderPath, splitPath } from "./FolderPath";

describe("splitPath", () => {
  it("keeps the folder's own name apart from where it is, with either separator", () => {
    expect(splitPath("D:/proyectos/albi/reuniones")).toEqual({ head: "D:/proyectos/albi", tail: "/reuniones" });
    expect(splitPath("C:\\Users\\Jorge\\Documentos\\actas")).toEqual({ head: "C:\\Users\\Jorge\\Documentos", tail: "\\actas" });
  });

  it("ignores a trailing separator and copes with a path that has none", () => {
    expect(splitPath("D:/proyectos/albi/")).toEqual({ head: "D:/proyectos", tail: "/albi" });
    expect(splitPath("reuniones")).toEqual({ head: "", tail: "reuniones" });
    expect(splitPath("/")).toEqual({ head: "", tail: "/" });
    expect(splitPath("")).toEqual({ head: "", tail: "" });
  });
});

describe("FolderPath", () => {
  beforeEach(() => { invoke.mockReset(); });
  afterEach(() => { delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; });

  it("shows the whole path as the tooltip and the name of the folder as text", () => {
    render(<FolderPath path="D:/proyectos/albi/reuniones" />);
    expect(screen.getByTitle("D:/proyectos/albi/reuniones").textContent).toBe("D:/proyectos/albi/reuniones");
    screen.getByText("/reuniones");
  });

  it("offers no button in a browser, which cannot open a folder", () => {
    render(<FolderPath path="D:/proyectos/albi" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  describe("in the desktop app", () => {
    beforeEach(() => { (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}; });

    it("opens exactly the path it shows", async () => {
      invoke.mockResolvedValue(undefined);
      render(<FolderPath path="D:/proyectos/albi/reuniones" />);
      fireEvent.click(screen.getByRole("button", { name: "Abrir la carpeta D:/proyectos/albi/reuniones en el explorador" }));
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("open_folder", { path: "D:/proyectos/albi/reuniones" }));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("says why when the folder could not be opened, and forgets it on the next try", async () => {
      invoke.mockRejectedValueOnce("la carpeta ya no existe").mockResolvedValueOnce(undefined);
      render(<FolderPath path="D:/borrada" />);
      fireEvent.click(screen.getByRole("button"));
      expect((await screen.findByRole("alert")).textContent).toBe("la carpeta ya no existe");
      fireEvent.click(screen.getByRole("button"));
      await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });
  });
});
