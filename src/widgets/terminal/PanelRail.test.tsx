import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { panelTabs } from "./ConversationPanel";
import { PanelRail } from "./PanelRail";

const tabs = panelTabs("p1", true);

function rail(over: Partial<Parameters<typeof PanelRail>[0]> = {}) {
  const onTab = vi.fn();
  render(<PanelRail id="r" tabs={tabs} active="saved" panelOpen counts={{ open: 13, doubts: 0 }} onTab={onTab} {...over} />);
  return onTab;
}

describe("PanelRail", () => {
  it("has one icon per tab, named by its label with the counts, and marks only the open one", () => {
    rail({ counts: { open: 13, doubts: 2 } });
    expect(screen.getAllByRole("tab").map(t => t.getAttribute("aria-label"))).toEqual([
      "Lo guardado, 13 abiertos, 2 sin confirmar", "Conversación", "Relaciones", "Documentos", "Archivos",
    ]);
    expect(screen.getAllByRole("tab").filter(t => t.getAttribute("aria-selected") === "true")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: /Lo guardado/ }).textContent).toBe("13?");
  });

  it("marks nothing as open while the panel is folded, but still shows the counts", () => {
    rail({ panelOpen: false });
    expect(screen.getAllByRole("tab").every(t => t.getAttribute("aria-selected") === "false")).toBe(true);
    expect(screen.getByRole("tab", { name: /13 abiertos/ })).toBeTruthy();
  });

  it("asks for the tab that was clicked", () => {
    const onTab = rail();
    fireEvent.click(screen.getByRole("tab", { name: "Archivos" }));
    expect(onTab).toHaveBeenCalledWith("files");
  });

  it("moves between the tabs with the up and down arrows, and only the active one is in the tab order", () => {
    const onTab = rail({ active: "conversation" });
    expect(screen.getAllByRole("tab").map(t => t.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Conversación" }), { key: "ArrowDown" });
    expect(onTab).toHaveBeenLastCalledWith("graph");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Conversación" }), { key: "ArrowUp" });
    expect(onTab).toHaveBeenLastCalledWith("saved");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Conversación" }), { key: "End" });
    expect(onTab).toHaveBeenLastCalledWith("files");
  });

  it("holds the search and attach actions at its foot, and they can be disabled", () => {
    const onSearch = vi.fn();
    const onAttach = vi.fn();
    rail({ search: { open: false, disabled: false, onClick: onSearch }, attach: { disabled: true, onClick: onAttach } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar en la memoria del proyecto" }));
    expect(onSearch).toHaveBeenCalledTimes(1);
    const attach = screen.getByRole("button", { name: "Adjuntar archivos…" }) as HTMLButtonElement;
    expect(attach.disabled).toBe(true);
  });

  it("shows only the actions when there is no conversation yet", () => {
    rail({ tabs: [], search: { open: false, disabled: false, onClick: vi.fn() } });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("button", { name: "Buscar en la memoria del proyecto" })).toBeTruthy();
  });

  it("does not fold the panel when Home or End land on the tab that is already open", () => {
    const onTab = rail({ active: "saved" });
    fireEvent.keyDown(screen.getByRole("tab", { name: /Lo guardado/ }), { key: "Home" });
    expect(onTab).not.toHaveBeenCalled();
  });

  it("says in each tab's tooltip when the widget is too narrow to show the panel", () => {
    rail({ panelOpen: false, blocked: true });
    expect(screen.getByRole("tab", { name: "Archivos" }).getAttribute("title")).toContain("ensancha el widget");
  });
});
