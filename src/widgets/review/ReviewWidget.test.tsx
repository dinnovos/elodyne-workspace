// The whole widget: the list, accepting at once, dismissing only after a question, and what
// happens when the server disagrees. The network and the confirmation dialog are mocks.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({ id: "p1" as string | null }));
vi.mock("../../canvas/layout/store", () => ({ useDesktopProjectId: () => project.id }));
vi.mock("../../hooks/useConfirm", () => ({ confirm: vi.fn() }));
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchReviews: vi.fn(), resolveReview: vi.fn() };
});

import { confirm } from "../../hooks/useConfirm";
import * as api from "./api";
import { deferred } from "../history/fixtures";
import { advance, emitChange, flush } from "../history/testing";
import { BILLING, REPORTS, reviewItem, reviewList } from "./fixtures";
import { ReviewWidget } from "./ReviewWidget";

const fetchReviews = vi.mocked(api.fetchReviews);
const resolveReview = vi.mocked(api.resolveReview);
const confirmDialog = vi.mocked(confirm);

const mount = () => render(<ReviewWidget id="w1" config={{}} />);
const click = async (name: string | RegExp, index = 0) => {
  fireEvent.click(screen.getAllByRole("button", { name })[index]);
  await flush();
};
const cards = () => document.querySelectorAll(".rv-card");

beforeEach(() => {
  vi.useFakeTimers();
  project.id = "p1";
  fetchReviews.mockReset();
  resolveReview.mockReset();
  confirmDialog.mockReset();
  resolveReview.mockResolvedValue({});
  fetchReviews.mockResolvedValue(reviewList([
    reviewItem("a"),
    reviewItem("b", { entity: reviewItem("x").entity && { ...reviewItem("x").entity!, id: "entity:other", title: "Otra decisión" } }),
  ]));
  // The dialog confirms by default; a test that wants to cancel changes it.
  confirmDialog.mockImplementation(opts => opts.onConfirm());
});

afterEach(() => vi.useRealTimers());

describe("the list", () => {
  it("asks for a project when the desktop has none", async () => {
    project.id = null;
    mount();
    await flush();
    screen.getByText(/La bandeja es de un proyecto/);
    expect(fetchReviews).not.toHaveBeenCalled();
  });

  it("shows the open items and how many there are", async () => {
    mount();
    await flush();
    expect(cards()).toHaveLength(2);
    expect(document.querySelector(".rv-count")?.textContent).toBe("2");
    screen.getByText("Cachear consultas de Superset 10 minutos");
    screen.getByText("Otra decisión");
  });

  it("says there is nothing, and how things arrive", async () => {
    fetchReviews.mockResolvedValue(reviewList([]));
    mount();
    await flush();
    screen.getByText("Nada por revisar.");
    screen.getByText(/Lo que Claude guarde con una duda aparecerá aquí/);
    expect(document.querySelector(".rv-count")).toBeNull();
  });

  it("says it is loading, not that it is empty", async () => {
    fetchReviews.mockReturnValue(deferred<api.ReviewList>().promise);
    mount();
    await flush();
    screen.getByText("Cargando…");
    expect(screen.queryByText("Nada por revisar.")).toBeNull();
  });

  it("says why it could not read, and tries again on request", async () => {
    fetchReviews.mockRejectedValueOnce(new Error("server down"));
    mount();
    await flush();
    screen.getByText(/No pude leer la bandeja: server down/);
    expect(screen.queryByText("Nada por revisar.")).toBeNull();
    fetchReviews.mockResolvedValueOnce(reviewList([reviewItem("a")]));
    await click("Reintentar");
    expect(cards()).toHaveLength(1);
  });

  it("shows what Claude saved with a doubt while it is open", async () => {
    mount();
    await flush();
    fetchReviews.mockResolvedValue(reviewList([reviewItem("new", { title: "Una duda nueva" }), reviewItem("a"), reviewItem("b")]));
    emitChange("reviews");
    await advance(900);
    screen.getByText("Una duda nueva");
    expect(document.querySelector(".rv-count")?.textContent).toBe("3");
  });
});

describe("accepting", () => {
  it("acts at once, without a question, with the components left chosen", async () => {
    mount();
    await flush();
    await click("Aceptar");
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(resolveReview).toHaveBeenCalledWith("a", "accept", [REPORTS.id]);
    expect(cards()).toHaveLength(1);
    expect(screen.queryByText("Cachear consultas de Superset 10 minutos")).toBeNull();
  });

  it("sends the components the user changed", async () => {
    mount();
    await flush();
    fireEvent.change(screen.getAllByLabelText("Añadir otro componente")[0], { target: { value: BILLING.id } });
    fireEvent.click(screen.getAllByRole("button", { name: "Reportes Superset" })[0]);
    await click("Aceptar");
    expect(resolveReview).toHaveBeenCalledWith("a", "accept", [BILLING.id]);
  });

  it("blocks the card while the server works, so it cannot be sent twice", async () => {
    const slow = deferred<unknown>();
    resolveReview.mockReturnValueOnce(slow.promise);
    mount();
    await flush();
    await click("Aceptar");
    expect((screen.getAllByRole("button", { name: "Aceptar" })[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Aceptar" })[0]);
    expect(resolveReview).toHaveBeenCalledTimes(1);

    await act(async () => { slow.resolve({}); });
    await flush();
    expect(cards()).toHaveLength(1);
  });
});

describe("dismissing", () => {
  it("asks first, naming what Claude saved and what happens to it", async () => {
    confirmDialog.mockImplementation(() => {}); // the dialog stays open
    mount();
    await flush();
    await click("Descartar");
    expect(confirmDialog).toHaveBeenCalledOnce();
    const opts = confirmDialog.mock.calls[0][0];
    expect(opts.message).toContain("«Cachear consultas de Superset 10 minutos»");
    expect(opts.message).toContain("archiva");
    expect(opts.danger).toBe(true);
    expect(resolveReview).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(2);
  });

  it("does nothing when the question is cancelled", async () => {
    confirmDialog.mockImplementation(opts => opts.onCancel?.());
    mount();
    await flush();
    await click("Descartar");
    expect(resolveReview).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(2);
  });

  it("dismisses once confirmed", async () => {
    mount();
    await flush();
    await click("Descartar", 1);
    expect(resolveReview).toHaveBeenCalledWith("b", "dismiss", undefined);
    expect(cards()).toHaveLength(1);
    screen.getByText("Cachear consultas de Superset 10 minutos");
  });

  it("does not ask about something that is gone or already confirmed: there is nothing to lose", async () => {
    fetchReviews.mockResolvedValue(reviewList([reviewItem("a", { stale: "gone", entity: null })]));
    mount();
    await flush();
    await click("Quitar de la lista");
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(resolveReview).toHaveBeenCalledWith("a", "dismiss", undefined);
    expect(cards()).toHaveLength(0);
  });
});

describe("when the server disagrees", () => {
  it("keeps the card, says what went wrong on it, and lets the user try again", async () => {
    resolveReview.mockRejectedValueOnce(new Error("choose a component to connect it to"));
    mount();
    await flush();
    await click("Aceptar");
    expect(cards()).toHaveLength(2);
    expect(screen.getByRole("alert").textContent).toBe("choose a component to connect it to");
    expect((screen.getAllByRole("button", { name: "Aceptar" })[0] as HTMLButtonElement).disabled).toBe(false);

    await click("Aceptar");
    expect(cards()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads the list again when someone else resolved it first (Claude, another window)", async () => {
    resolveReview.mockRejectedValueOnce(new Error("this item is already resolved"));
    mount();
    await flush();
    fetchReviews.mockResolvedValue(reviewList([reviewItem("b")]));
    const reads = fetchReviews.mock.calls.length;
    await click("Aceptar");
    await advance(100);
    expect(fetchReviews.mock.calls.length).toBe(reads + 1);
    expect(cards()).toHaveLength(1);
  });

  it("does not mix up two cards: one failing leaves the other alone", async () => {
    resolveReview.mockRejectedValueOnce(new Error("boom"));
    mount();
    await flush();
    await click("Aceptar", 0);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await click("Aceptar", 1);
    expect(resolveReview).toHaveBeenLastCalledWith("b", "accept", [REPORTS.id]);
    expect(cards()).toHaveLength(1);
  });
});

describe("changing project", () => {
  it("shows the new project's inbox, nothing of the old one", async () => {
    const view = mount();
    await flush();
    expect(cards()).toHaveLength(2);
    project.id = "p2";
    fetchReviews.mockResolvedValue(reviewList([reviewItem("z", { title: "Duda de otro proyecto" })]));
    view.rerender(<ReviewWidget id="w1" config={{}} />);
    await flush();
    expect(fetchReviews).toHaveBeenLastCalledWith("p2");
    expect(cards()).toHaveLength(1);
    screen.getByText("Duda de otro proyecto");
  });
});
