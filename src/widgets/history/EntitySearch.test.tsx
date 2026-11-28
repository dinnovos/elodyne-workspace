import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, searchEntities: vi.fn() };
});

import * as api from "./api";
import type { SearchResult } from "./api";
import { EntitySearch } from "./EntitySearch";
import { deferred, entity } from "./fixtures";
import { advance, flush } from "./testing";

const searchEntities = vi.mocked(api.searchEntities);

const ana = entity("ana", "Ana Ruiz", null, { kind: "person", summary: "Producto" });
const billing = entity("bill", "Módulo de facturación", null, { kind: "component", summary: "Cobra  y\nfactura todo lo que hace el sistema de cobro y la facturación de los clientes del servicio mensual de albi" });
const decision = entity("dec", "Asignación por zona", "2026-11-10T16:15:00+00:00");
const result = (...items: ReturnType<typeof entity>[]): SearchResult => ({ items, truncated: false });

function show(props: Partial<React.ComponentProps<typeof EntitySearch>> = {}) {
  const handlers = { onPick: vi.fn(), onClose: undefined as (() => void) | undefined };
  const all = { projectId: "p1", ...handlers, ...props };
  return { ...render(<EntitySearch {...all} />), onPick: all.onPick as ReturnType<typeof vi.fn> };
}
const box = () => screen.getByRole("searchbox");
const type = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers();
  searchEntities.mockReset();
  searchEntities.mockResolvedValue(result(ana, billing, decision));
});
afterEach(() => vi.useRealTimers());

describe("what it lists", () => {
  it("lists what changed last as soon as it opens, with nothing typed, so there is something to browse", async () => {
    show();
    await flush();
    expect(searchEntities).toHaveBeenCalledWith("p1", "", null);
    const rows = [...document.querySelectorAll(".hw-result")].map(r => r.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("Persona");
    expect(rows[0]).toContain("Ana Ruiz");
    expect(rows[0]).toContain("Producto");
  });

  it("shows a date for what happened and a short summary for what did not, in plain words", async () => {
    show();
    await flush();
    const subs = [...document.querySelectorAll(".hw-result-sub")].map(r => r.textContent ?? "");
    expect(subs[0]).toBe("Producto");
    expect(subs[1].endsWith("…")).toBe(true);
    expect(subs[1].length).toBeLessThanOrEqual(91);
    expect(subs[1]).not.toContain("\n");
    expect(subs[2]).toMatch(/^mar 10 nov · 11:15$/);
  });

  it("says how many there are, for a screen reader", async () => {
    show();
    await flush();
    expect(screen.getByRole("status").textContent).toBe("3 resultados");
  });

  it("is shown as text: whatever Claude read is never turned into markup", async () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    searchEntities.mockResolvedValue(result(entity("h", hostile, null, { summary: hostile })));
    show();
    await flush();
    expect(document.querySelector(".hw-results img, .hw-results script")).toBeNull();
    expect(document.querySelector(".hw-results")?.textContent).toContain(hostile);
  });
});

describe("typing", () => {
  it("searches once typing settles, for the last text, trimmed", async () => {
    show();
    await flush();
    searchEntities.mockClear();
    for (const text of ["a", "as", "asig", "  asig  "]) {
      fireEvent.change(box(), { target: { value: text } });
      await advance(100);
    }
    expect(searchEntities).not.toHaveBeenCalled();
    await advance(300);
    expect(searchEntities).toHaveBeenCalledTimes(1);
    expect(searchEntities).toHaveBeenCalledWith("p1", "  asig  ", null);
  });

  it("goes back to the latest changed when the text is cleared, without waiting", async () => {
    show();
    await flush();
    await type("asig");
    await advance(300);
    searchEntities.mockClear();
    fireEvent.change(box(), { target: { value: "" } });
    await flush();
    expect(searchEntities).toHaveBeenCalledWith("p1", "", null);
  });

  it("narrows to a kind, keeping what was typed", async () => {
    show();
    await flush();
    expect(screen.getByRole("button", { name: "Todo" }).getAttribute("aria-pressed")).toBe("true");
    await type("ana");
    await advance(300);
    fireEvent.click(screen.getByRole("button", { name: "Personas" }));
    await advance(300);
    expect(searchEntities).toHaveBeenLastCalledWith("p1", "ana", "person");
    expect(screen.getByRole("button", { name: "Personas" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Todo" }).getAttribute("aria-pressed")).toBe("false");
    for (const [name, kind] of [["Componentes", "component"], ["Lecciones", "lesson"]]) {
      fireEvent.click(screen.getByRole("button", { name }));
      await advance(300);
      expect(searchEntities).toHaveBeenLastCalledWith("p1", "ana", kind);
    }
  });
});

describe("choosing", () => {
  it("opens what is clicked", async () => {
    const { onPick } = show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Módulo de facturación/ }));
    expect(onPick).toHaveBeenCalledWith("entity:bill");
  });

  it("opens the first result with Enter", async () => {
    const { onPick } = show();
    await flush();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith("entity:ana");
  });

  it("does nothing with Enter when there is nothing, or while it is still searching", async () => {
    searchEntities.mockResolvedValue(result());
    const { onPick } = show();
    await flush();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onPick).not.toHaveBeenCalled();

  });

  it("does not open something from the old results while the new text is still being searched", async () => {
    const { onPick } = show();
    await flush();
    expect(document.querySelectorAll(".hw-result")).toHaveLength(3); // the answer to the old text is on screen
    fireEvent.change(box(), { target: { value: "zzz" } });
    await advance(100); // typing has not settled: nothing is known about "zzz" yet
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onPick).not.toHaveBeenCalled();
    await advance(300);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onPick).toHaveBeenCalledOnce();
  });

  it("can be left with Cancelar or Escape when there is somewhere to go back to, and not otherwise", async () => {
    const onClose = vi.fn();
    const first = show({ onClose });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    first.unmount();

    show();
    await flush();
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
    fireEvent.keyDown(box(), { key: "Escape" }); // nothing to do, and nothing breaks
  });
});

describe("what it says when there is nothing to show", () => {
  it("says it is searching, not that there is nothing", async () => {
    searchEntities.mockReturnValue(deferred<SearchResult>().promise);
    show();
    await flush();
    expect(screen.getByText("Buscando…", { selector: "p" })).toBeTruthy();
    expect(screen.queryByText(/No encontré nada/)).toBeNull();
  });

  it("names what it did not find, or says there is nothing of that kind yet", async () => {
    searchEntities.mockResolvedValue(result());
    show();
    await flush();
    screen.getByText("Todavía no hay nada de este tipo.");
    await type("  zzz  ");
    await advance(300);
    screen.getByText("No encontré nada con «zzz».");
  });

  it("says why it could not search", async () => {
    searchEntities.mockRejectedValue(new Error("server down"));
    show();
    await flush();
    screen.getByText(/No pude buscar: server down/);
    expect(screen.queryByText(/No encontré nada/)).toBeNull();
  });

  it("says when there are more than it shows", async () => {
    searchEntities.mockResolvedValue({ items: [ana], truncated: true });
    show();
    await flush();
    screen.getByText("Hay más: escribe algo más para afinar.");
  });
});

describe("answers out of order, and another project", () => {
  it("never shows the answer to an older search over a newer one", async () => {
    show();
    await flush();
    const slow = deferred<SearchResult>();
    const quick = deferred<SearchResult>();
    searchEntities.mockReturnValueOnce(slow.promise).mockReturnValueOnce(quick.promise);
    await type("a");
    await advance(300);
    await type("an");
    await advance(300);
    await act(async () => { quick.resolve(result(entity("n", "The newest answer", null))); });
    await act(async () => { slow.resolve(result(entity("o", "The stale answer", null))); });
    await flush();
    screen.getByText("The newest answer");
    expect(screen.queryByText("The stale answer")).toBeNull();
  });

  it("searches the new project, and drops what the old one was still going to say", async () => {
    const late = deferred<SearchResult>();
    searchEntities.mockReturnValueOnce(late.promise);
    const view = render(<EntitySearch projectId="p1" onPick={vi.fn()} />);
    await flush();
    searchEntities.mockResolvedValueOnce(result(entity("z", "Of the new project", null)));
    view.rerender(<EntitySearch projectId="p2" onPick={vi.fn()} />);
    await flush();
    await act(async () => { late.resolve(result(entity("o", "Of the old project", null))); });
    await flush();
    expect(searchEntities).toHaveBeenLastCalledWith("p2", "", null);
    screen.getByText("Of the new project");
    expect(screen.queryByText("Of the old project")).toBeNull();
  });
});
