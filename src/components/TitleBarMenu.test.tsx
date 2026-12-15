import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runUpdateCheck = vi.fn();
vi.mock("../hooks/appUpdateFlow", () => ({ runUpdateCheck: (options: unknown) => runUpdateCheck(options) }));
const showToast = vi.fn();
vi.mock("../hooks/toastStore", () => ({ showToast: (message: string) => showToast(message) }));

import { TitleBarMenu } from "./TitleBarMenu";

const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Menú de Elodyne" }));
const item = () => screen.getByRole("menuitem", { name: "Buscar actualizaciones" });

describe("TitleBarMenu", () => {
  beforeEach(() => {
    runUpdateCheck.mockReset().mockResolvedValue({ outcome: "up-to-date" });
    showToast.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it("starts closed and opens with its button", () => {
    render(<TitleBarMenu version="0.2.0" />);
    expect(screen.queryByRole("menu")).toBeNull();
    openMenu();
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Menú de Elodyne" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("closes with Escape, with a click outside and with the button again", () => {
    render(<TitleBarMenu version="0.2.0" />);
    openMenu();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();

    openMenu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();

    openMenu();
    openMenu();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("asks for a check on purpose, closes, and tells the person they are up to date", async () => {
    render(<TitleBarMenu version="0.2.0" />);
    openMenu();
    fireEvent.click(item());

    expect(screen.queryByRole("menu")).toBeNull();
    expect(runUpdateCheck).toHaveBeenCalledWith({ manual: true });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("Ya tienes la última versión (0.2.0)."));
  });

  it("says nothing more when a newer version is offered: the dialog is the answer", async () => {
    runUpdateCheck.mockResolvedValue({ outcome: "offered" });
    render(<TitleBarMenu version="0.2.0" />);
    openMenu();
    await act(async () => { fireEvent.click(item()); });

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("Buscando actualizaciones…");
  });

  it("tells the person when something else is in the way", async () => {
    runUpdateCheck.mockResolvedValue({ outcome: "busy" });
    render(<TitleBarMenu version="0.2.0" />);
    openMenu();
    fireEvent.click(item());
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining("en curso")));
  });

  it("tells the person why a check failed", async () => {
    runUpdateCheck.mockResolvedValue({ outcome: "failed", reason: "offline" });
    render(<TitleBarMenu version="0.2.0" />);
    openMenu();
    fireEvent.click(item());
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("No se pudo buscar actualizaciones: offline"));
  });

  it("does not need the version to say the app is up to date", async () => {
    render(<TitleBarMenu version={null} />);
    openMenu();
    fireEvent.click(item());
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("Ya tienes la última versión."));
  });
});
