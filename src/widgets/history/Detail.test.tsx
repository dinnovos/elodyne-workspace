import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchDetail: vi.fn(), fetchContent: vi.fn() };
});

import * as api from "./api";
import type { EntityDetail } from "./api";
import { Detail, authorLabel } from "./Detail";
import { deferred, detail, detailCommit } from "./fixtures";
import { advance, emitChange, flush } from "./testing";

const fetchDetail = vi.mocked(api.fetchDetail);
const fetchContent = vi.mocked(api.fetchContent);
const ID = "entity:d";

function show(data: EntityDetail, onShowPerson?: (id: string) => void) {
  fetchDetail.mockResolvedValue(data);
  return render(<Detail id={ID} onShowPerson={onShowPerson} />);
}
const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";

beforeEach(() => {
  vi.useFakeTimers();
  fetchDetail.mockReset();
  fetchContent.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("where it comes from", () => {
  it("says who saved it, when, in which project and from what", async () => {
    show(detail());
    await flush();
    expect(text(".hw-detail-meta")).toBe("Guardado por Claude hace 12 minutos · en Albi · de decisions.md");
  });

  it("says when it is not confirmed, and uses the author's id when there is no name", async () => {
    const base = detail();
    show(detail({
      project_name: null,
      entity: { ...base.entity, created_by_name: null, created_by: "user", confirmation: "suggested", origin: { kind: "conversation" } },
    }));
    await flush();
    expect(text(".hw-detail-meta")).toBe("Guardado por ti hace 12 minutos · sin confirmar");
  });
});

describe("its own fields", () => {
  it("are labelled in Spanish when known, tidied when not, and left out when empty", async () => {
    show(detail({
      fields: {
        alternatives: "Mantener la asignación manual", priority: "high", custom_thing: "valor", empty: "  ", nothing: null,
        list: ["a", "", "b"], nested: { a: 1 }, flag: true, count: 3,
      },
    }));
    await flush();
    const rows = [...document.querySelectorAll(".hw-field")].map(r => [r.querySelector("dt")?.textContent, r.querySelector("dd")?.textContent]);
    expect(rows).toEqual([
      ["Alternativas descartadas", "Mantener la asignación manual"],
      ["Prioridad", "high"],
      ["Custom thing", "valor"],
      ["List", "a, b"],
      ["Nested", '{"a":1}'],
      ["Flag", "true"],
      ["Count", "3"],
    ]);
  });

  it("do not repeat the reason, which is on the card in the middle", async () => {
    show(detail({ fields: { rationale: "porque sí" } }));
    await flush();
    expect(document.querySelector(".hw-fields")).toBeNull();
    expect(screen.queryByText("porque sí")).toBeNull();
  });

  it("are shown as text: whatever Claude read is never turned into markup", async () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const base = detail();
    show(detail({ fields: { note: hostile }, entity: { ...base.entity, origin: { kind: "file", ref: hostile } } }));
    await flush();
    expect(document.querySelector(".hw-detail img, .hw-detail script")).toBeNull();
    expect(document.querySelector(".hw-detail")?.textContent).toContain(hostile);
  });
});

describe("a person", () => {
  const ana = () => ({
    ...detail().entity, id: "entity:ana", kind: "person", title: "Ana Ruiz", origin: null,
  });

  it("is known by its emails and aliases, and it says when it is the user", async () => {
    show(detail({
      entity: ana(), person: { emails: ["ana@x.co", "ana.ruiz@y.co"], aliases: ["ana"], is_self: true },
      commits: [detailCommit("abc1234def5678", "feat: zonas", "Ana Ruiz", 180)],
    }));
    await flush();
    const blocks = [...document.querySelectorAll(".hw-detail-block")].map(b => b.textContent);
    expect(blocks[0]).toBe("Se le conoce comoEres tú.ana@x.co, ana.ruiz@y.co, ana");
    expect(blocks[1]).toContain("abc1234");
    expect(blocks[1]).toContain("feat: zonas");
    expect(blocks[1]).toContain("Ana Ruiz · hace 3 horas");
  });

  it("says so when nobody has told how it is known, or what it did", async () => {
    show(detail({ entity: ana(), person: { emails: [], aliases: [], is_self: false } }));
    await flush();
    screen.getByText("Sin correos ni alias todavía.");
    screen.getByText("Sin commits todavía.");
    expect(screen.queryByText("Eres tú.")).toBeNull();
  });

  it("offers everything of them in the timeline", async () => {
    const onShowPerson = vi.fn();
    show(detail({ entity: ana(), person: { emails: ["a@x.co"], aliases: [], is_self: false } }), onShowPerson);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Ver todo lo de Ana Ruiz en la Historia" }));
    expect(onShowPerson).toHaveBeenCalledWith("entity:ana");
  });

  it("has no such button where nobody can handle it", async () => {
    show(detail({ entity: ana(), person: { emails: [], aliases: [], is_self: false } }));
    await flush();
    expect(screen.queryByRole("button", { name: /Ver todo lo de/ })).toBeNull();
  });
});

describe("a component", () => {
  const billing = () => ({ ...detail().entity, id: "entity:billing", kind: "component", title: "Billing", origin: null });

  it("says where it lives, by the folder's name, and what was done there lately", async () => {
    const onShowPerson = vi.fn();
    show(detail({
      entity: billing(),
      anchors: [{ folder: "albi_saas", glob: "src/billing/**", symbol: "Invoice" }, { folder: "albi_saas", glob: "db/billing.sql", symbol: null }],
      commits: [detailCommit("ccc0001", "fix: iva", "Luis", 30)],
    }), onShowPerson);
    await flush();
    const blocks = [...document.querySelectorAll(".hw-detail-block")].map(b => b.textContent);
    expect(blocks[0]).toBe("Vive enalbi_saas src/billing/** · Invoicealbi_saas db/billing.sql");
    expect(blocks[1]).toContain("fix: iva");
    expect(blocks[1]).toContain("Luis · hace 30 minutos");
    expect(screen.queryByRole("button", { name: /Ver todo lo de/ }), "only people have a timeline filter").toBeNull();
  });

  it("says so when it is anchored nowhere yet", async () => {
    show(detail({ entity: billing(), anchors: [] }));
    await flush();
    screen.getByText("Sin carpetas todavía.");
    screen.getByText("Sin commits todavía.");
  });
});

describe("anything else", () => {
  it("has no people, folders or commits section", async () => {
    show(detail());
    await flush();
    expect(document.querySelector(".hw-detail-block")).toBeNull();
    expect(screen.queryByText("Últimos commits")).toBeNull();
  });
});

describe("the full text", () => {
  const withText = () => detail({ content_chars: 24_000 });

  it("is not offered when there is none", async () => {
    show(detail());
    await flush();
    expect(screen.queryByRole("button", { name: /texto completo/ })).toBeNull();
  });

  it("says how long it is, and is fetched only when asked for", async () => {
    show(withText());
    await flush();
    expect(fetchContent).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Ver texto completo (24.000 caracteres)" });
  });

  it("shows it as text, hides it again, and does not fetch it twice", async () => {
    fetchContent.mockResolvedValue({ content: "Acta de la reunión\n- se acordó X" });
    show(withText());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Ver texto completo/ }));
    await flush();
    expect(document.querySelector(".hw-fulltext")?.textContent).toBe("Acta de la reunión\n- se acordó X");

    fireEvent.click(screen.getByRole("button", { name: "Ocultar texto" }));
    expect(document.querySelector(".hw-fulltext")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ver texto completo/ }));
    await flush();
    expect(document.querySelector(".hw-fulltext")).not.toBeNull();
    expect(fetchContent).toHaveBeenCalledTimes(1);
    expect(fetchContent).toHaveBeenCalledWith(ID);
  });

  it("never turns it into markup", async () => {
    const hostile = '<img src=x onerror="alert(1)"><b>negrita</b>';
    fetchContent.mockResolvedValue({ content: hostile });
    show(withText());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Ver texto completo/ }));
    await flush();
    expect(document.querySelector(".hw-fulltext img, .hw-fulltext b")).toBeNull();
    expect(text(".hw-fulltext")).toBe(hostile);
  });

  it("says it is loading, and why it failed, and tries again on request", async () => {
    const slow = deferred<{ content: string | null }>();
    fetchContent.mockReturnValueOnce(slow.promise);
    show(withText());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Ver texto completo/ }));
    await flush();
    screen.getByText("Cargando…");

    await act(async () => { slow.reject(new Error("boom")); });
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("No pude leer el texto: boom");

    fetchContent.mockResolvedValueOnce({ content: "ya sí" });
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await flush();
    expect(text(".hw-fulltext")).toBe("ya sí");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("starts closed again for another entity", async () => {
    fetchContent.mockResolvedValue({ content: "texto" });
    const view = show(withText());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Ver texto completo/ }));
    await flush();

    const other = detail({ content_chars: 5 });
    fetchDetail.mockResolvedValue({ ...other, entity: { ...other.entity, id: "entity:other" } });
    view.rerender(<Detail id="entity:other" />);
    await flush();
    expect(document.querySelector(".hw-fulltext")).toBeNull();
    screen.getByRole("button", { name: /Ver texto completo \(5 caracteres\)/ });
  });
});

describe("loading and failing", () => {
  it("says it is loading, not that there is nothing", async () => {
    fetchDetail.mockReturnValue(deferred<EntityDetail>().promise);
    render(<Detail id={ID} />);
    await flush();
    screen.getByText("Cargando detalle…");
  });

  it("says why it could not read", async () => {
    fetchDetail.mockRejectedValue(new Error("boom"));
    render(<Detail id={ID} />);
    await flush();
    screen.getByText(/No pude leer el detalle: boom/);
  });

  it("keeps what it had when a later read fails", async () => {
    show(detail({ fields: { priority: "high" } }));
    await flush();
    fetchDetail.mockRejectedValueOnce(new Error("blip"));
    emitChange("memory");
    await advance(900);
    screen.getByText("high");
    expect(screen.queryByText(/No pude leer el detalle/)).toBeNull();
  });
});

describe("live", () => {
  it("shows what changed once the changes pause, one read for a burst, and ignores the rest", async () => {
    fetchDetail.mockResolvedValueOnce(detail({ fields: { priority: "low" } }));
    render(<Detail id={ID} />);
    await flush();
    screen.getByText("low");

    fetchDetail.mockResolvedValue(detail({ fields: { priority: "high" } }));
    for (let i = 0; i < 5; i++) {
      emitChange("memory");
      await advance(100);
    }
    await advance(900);
    screen.getByText("high");
    expect(fetchDetail).toHaveBeenCalledTimes(2);

    emitChange("projects");
    await advance(2_000);
    expect(fetchDetail).toHaveBeenCalledTimes(2);
  });

  it("never lets an older answer overwrite a newer one", async () => {
    fetchDetail.mockResolvedValueOnce(detail({ fields: { priority: "first" } }));
    render(<Detail id={ID} />);
    await flush();
    const slow = deferred<EntityDetail>();
    const fast = deferred<EntityDetail>();
    fetchDetail.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    emitChange("memory");
    await advance(900);
    emitChange("memory");
    await advance(900);
    await act(async () => { fast.resolve(detail({ fields: { priority: "newest" } })); });
    await act(async () => { slow.resolve(detail({ fields: { priority: "stale" } })); });
    await flush();
    screen.getByText("newest");
    expect(screen.queryByText("stale")).toBeNull();
  });

  it("shows nothing of the old entity while the new one loads, under the new one's relations", async () => {
    fetchDetail.mockResolvedValueOnce(detail({ fields: { priority: "of the old one" } }));
    const view = render(<Detail id={ID} />);
    await flush();
    screen.getByText("of the old one");

    fetchDetail.mockReturnValueOnce(deferred<EntityDetail>().promise);
    view.rerender(<Detail id="entity:other" />);
    await flush();
    expect(screen.queryByText("of the old one")).toBeNull();
    screen.getByText("Cargando detalle…");
  });

  it("starts from nothing for another entity, and drops the late answer of the old one", async () => {
    const late = deferred<EntityDetail>();
    fetchDetail.mockReturnValueOnce(late.promise);
    const view = render(<Detail id={ID} />);
    fetchDetail.mockResolvedValueOnce(detail({ fields: { priority: "of the new one" } }));
    view.rerender(<Detail id="entity:other" />);
    await flush();
    await act(async () => { late.resolve(detail({ fields: { priority: "of the old one" } })); });
    await flush();
    screen.getByText("of the new one");
    expect(screen.queryByText("of the old one")).toBeNull();
  });

  it("stops listening when it goes away", async () => {
    fetchDetail.mockResolvedValue(detail());
    const view = render(<Detail id={ID} />);
    await flush();
    view.unmount();
    emitChange("memory");
    await advance(2_000);
    expect(fetchDetail).toHaveBeenCalledTimes(1);
  });
});

describe("who saved it, in words", () => {
  it("is the name when there is one, otherwise what kind of author it was", () => {
    expect(authorLabel("Claude", "agent")).toBe("Claude");
    expect(authorLabel(null, "user")).toBe("ti");
    expect(authorLabel(null, "agent")).toBe("un agente");
    expect(authorLabel(null, "auto")).toBe("Elodyne");
    expect(authorLabel(null, "something else")).toBe("something else");
    expect(authorLabel(null, "constructor")).toBe("constructor");
  });
});

