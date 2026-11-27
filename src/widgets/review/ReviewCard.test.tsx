import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entity } from "../history/fixtures";
import { BILLING, REPORTS, SEARCH, reviewItem } from "./fixtures";
import { ReviewCard } from "./ReviewCard";

const ALL = [REPORTS, BILLING, SEARCH];

function show(item = reviewItem("a"), over: Partial<React.ComponentProps<typeof ReviewCard>> = {}) {
  const handlers = { onAccept: vi.fn(), onDismiss: vi.fn() };
  const view = render(<ReviewCard item={item} components={ALL} busy={false} {...handlers} {...over} />);
  return { ...view, ...handlers };
}

describe("what the card says", () => {
  it("gives Claude's doubt, who raised it and when, then what it is about and why", () => {
    const { container } = show();
    expect(screen.getByText("¿A qué componente afecta?")).toBeTruthy();
    expect(container.querySelector(".rv-meta")?.textContent).toBe("Claude · hace 12 minutos");
    expect(container.querySelector(".rv-kind")?.textContent).toBe("Decisión");
    expect(container.querySelector(".rv-entity-title")?.textContent).toBe("Cachear consultas de Superset 10 minutos");
    expect(container.querySelector(".rv-why")?.textContent).toBe("Por qué: Los reportes se consultan en bloque al cierre");
    expect(container.querySelector(".rv-when")?.textContent).toMatch(/^jue 19 nov · 12:10 · de decisions\.md$/);
  });

  it("falls back to the summary when there is no reason, and says when nothing is dated", () => {
    const item = reviewItem("a", { entity: entity("x", "Una idea", null, { kind: "idea", summary: "Probar zonas", confirmation: "suggested" }) });
    const { container } = show(item);
    expect(container.querySelector(".rv-why")?.textContent).toBe("Resumen: Probar zonas");
    expect(container.querySelector(".rv-when")?.textContent).toBe("sin fecha");
  });

  it("shows only text: whatever Claude read is never turned into markup", () => {
    const hostile = '<img src=x onerror="alert(1)"> <script>alert(2)</script>';
    const item = reviewItem("a", {
      title: hostile,
      entity: entity("x", hostile, null, { summary: hostile, confirmation: "suggested" }),
    });
    const { container } = show(item);
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.textContent).toContain(hostile);
  });

  it("is a labelled region for a screen reader", () => {
    show();
    expect(screen.getByRole("article").getAttribute("aria-labelledby")).toBeTruthy();
  });
});

describe("where it would go", () => {
  it("offers the suggested components already chosen, and sends them on accept", () => {
    const { onAccept } = show();
    expect(screen.getByRole("button", { name: "Reportes Superset" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(onAccept).toHaveBeenCalledWith([REPORTS.id]);
  });

  it("lets the user unchoose it: accepting then only confirms, and says so", () => {
    const { onAccept } = show();
    fireEvent.click(screen.getByRole("button", { name: "Reportes Superset" }));
    expect(screen.getByRole("button", { name: "Reportes Superset" }).getAttribute("aria-pressed")).toBe("false");
    screen.getByText("Sin componente: aceptar solo lo confirma.");
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(onAccept).toHaveBeenCalledWith([]);
    fireEvent.click(screen.getByRole("button", { name: "Reportes Superset" }));
    expect(screen.queryByText(/Sin componente/)).toBeNull();
  });

  it("adds another of the project's components, chosen from a list that leaves out the ones already shown", () => {
    const { onAccept } = show();
    const select = screen.getByLabelText("Añadir otro componente") as HTMLSelectElement;
    expect([...select.options].map(o => o.textContent)).toEqual(["Añadir otro componente…", "Billing", "Search"]);

    fireEvent.change(select, { target: { value: BILLING.id } });
    expect(screen.getByRole("button", { name: "Billing" }).getAttribute("aria-pressed")).toBe("true");
    expect([...(screen.getByLabelText("Añadir otro componente") as HTMLSelectElement).options].map(o => o.textContent))
      .toEqual(["Añadir otro componente…", "Search"]);

    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(onAccept).toHaveBeenCalledWith([REPORTS.id, BILLING.id]);
  });

  it("works when Claude suggested none: the user picks from the project's", () => {
    const { onAccept } = show(reviewItem("a", { suggested_components: [] }));
    screen.getByText("Claude no sugirió ninguno.");
    fireEvent.change(screen.getByLabelText("Añadir otro componente"), { target: { value: SEARCH.id } });
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(onAccept).toHaveBeenCalledWith([SEARCH.id]);
  });

  it("has no list to choose from when the project has no other component", () => {
    show(reviewItem("a"), { components: [REPORTS] });
    expect(screen.queryByLabelText("Añadir otro componente")).toBeNull();
  });

  it("does not ask for a component when the item is a plain question", () => {
    const { onAccept } = show(reviewItem("q", { kind: "question", entity: null, suggested_components: [], detail: "¿Usamos Postgres?" }));
    screen.getByText("¿Usamos Postgres?");
    expect(screen.queryByText("Componente")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(onAccept).toHaveBeenCalledWith([]);
  });
});

describe("the two decisions", () => {
  it("dismisses without choosing anything", () => {
    const { onDismiss, onAccept } = show();
    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onAccept).not.toHaveBeenCalled();
  });

  it("cannot be pressed twice while it is being resolved", () => {
    show(reviewItem("a"), { busy: true });
    expect((screen.getByRole("button", { name: "Aceptar" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Descartar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says what went wrong on the card itself", () => {
    show(reviewItem("a"), { error: "no se pudo" });
    expect(screen.getByRole("alert").textContent).toBe("no se pudo");
  });
});

describe("an item that cannot be decided any more", () => {
  it.each([
    ["gone", "Lo que Claude guardó ya no existe."],
    ["confirmed", "Ya está confirmado en otro sitio: no queda nada por decidir."],
  ] as const)("says so when it is %s, and only offers to remove it", (stale, text) => {
    const { onDismiss } = show(reviewItem("a", { stale, entity: stale === "gone" ? null : reviewItem("b").entity }));
    expect(screen.getByRole("note").textContent).toBe(text);
    expect(screen.queryByRole("button", { name: "Aceptar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Descartar" })).toBeNull();
    expect(screen.queryByText("Componente")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Quitar de la lista" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
