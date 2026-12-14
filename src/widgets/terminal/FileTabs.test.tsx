import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FileTabs } from "./FileTabs";
import { fileKey, TERMINAL_TAB } from "./openFiles";

const files = [{ root: "main", path: "docs/plan.md" }, { root: "main", path: "foto.png" }];

describe("FileTabs", () => {
  it("puts the terminal first and raises the tab on screen", () => {
    render(<FileTabs files={files} active={fileKey(files[0])} onSelect={vi.fn()} onClose={vi.fn()} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map(t => t.textContent?.trim())).toEqual(["Terminal", "plan.md", "foto.png"]);
    expect(tabs.map(t => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
  });

  it("selects a tab and closes a file by its own button", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<FileTabs files={files} active={TERMINAL_TAB} onSelect={onSelect} onClose={onClose} />);
    fireEvent.click(screen.getByRole("tab", { name: "foto.png" }));
    expect(onSelect).toHaveBeenCalledWith(fileKey(files[1]));
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(onSelect).toHaveBeenCalledWith(TERMINAL_TAB);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar plan.md" }));
    expect(onClose).toHaveBeenCalledWith(fileKey(files[0]));
  });
});
